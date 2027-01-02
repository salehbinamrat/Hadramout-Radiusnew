import { pdfGrid } from '../../lib/print-sheet';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { prisma } from '@/server/db/client';
import type { OperatorScope } from '@/server/auth/tenant-scope';
import { recognizedBatch,outputEvidence,printFields } from './voucher-output';
import { designImageFromDataUrl, parseCardDesign } from '@/lib/voucher-design-file';
import { resolveVoucherPrintPassword } from '@/lib/voucher-print-policy';
import {protectOutput} from './voucher-protection';
import { readPrintStock } from './voucher-print-stock';
import { voucherInputError } from './voucher-deletion';
import { retryVoucherTransaction } from './voucher-transaction';

const mm = 72 / 25.4;
const changed = () => voucherInputError('الدفعة غير مكتملة أو تغيّرت حالة كروتها. راجع المخزون قبل الطباعة.', 'CONFLICT');

function drawQr(doc: PDFKit.PDFDocument, value: string, x: number, y: number, w: number, h: number) {
  const matrix = QRCode.create(value, { errorCorrectionLevel: 'M' }).modules;
  const side = Math.min(w, h);
  const step = side / (matrix.size + 8);
  x += (w - side) / 2;
  y += (h - side) / 2;
  doc.rect(x, y, side, side).fill('#ffffff');
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (!matrix.get(r, c)) continue;
      const start = c;
      while (c + 1 < matrix.size && matrix.get(r, c + 1)) c++;
      doc.rect(x + (4 + start) * step, y + (4 + r) * step, (c - start + 1) * step, step);
    }
  }
  doc.fill('#000000');
}

// Reconstruct only an existing, intact, printable receipt after a client
// restart. The caller never supplies the profile, quantity or a new design.
export async function recoverBatchLayout(scope:OperatorScope,batchCode:unknown) {
  const blocked=()=>voucherInputError('الدفعة غير متاحة أو لم يعد كل مخزونها صالحًا للطباعة.','CONFLICT');
  if (typeof batchCode!=='string'||!recognizedBatch.test(batchCode)||scope.isDenied||scope.role==='AGENT') throw blocked();
  const stock=await readPrintStock({batchCode},scope,null);
  if(!stock.rows.length)throw blocked();
  const profileId=stock.rows[0].profileId;
  const batch=await prisma.voucherIssueBatch.findUnique({where:{batchCode}});
  if(!batch?.printDesignId || batch.batchCode!==batchCode || batch.total!==batch.issued ||
    batch.total!==stock.rows.length || batch.total!==stock.stockVersions.size ||
    stock.rows.some(v=>v.profileId!==profileId||v.batchCode!==batchCode||v.agentId))throw blocked();
  const s=JSON.parse(batch.profileSnapshot);
  if(s.transferred||(s.profileId&&s.profileId!==profileId)||(s.designId&&s.designId!==batch.printDesignId)||
    (profileId.startsWith('plan-')&&!s.designId))throw blocked();
  const design=await prisma.voucherPrintDesign.findUnique({where:{id:batch.printDesignId},select:{visualConfig:true}});
  const config=design?.visualConfig as {size?:{width:number;height:number};a4?:Parameters<typeof pdfGrid>[2]}|null;
  const grid=config?.size&&pdfGrid(config.size.width,config.size.height,config.a4??{},false);
  if(!grid)throw blocked();
  return {batchCode,profileId,totalQuantity:batch.total,pages:Math.ceil(batch.total/(grid.cols*grid.rows)),reprint:batch.printCount>0};
}

export async function createBatchPdf(scope: OperatorScope, body: Record<string, unknown> | null, revalidate?: (db:import('@prisma/client').Prisma.TransactionClient)=>Promise<void>, authorizedContact='') {
  const { batchCode, totalQuantity, profileId, templateId } = body ?? {};
  const agent=scope.role==='AGENT';
  if (typeof batchCode !== 'string' ||
      (agent?(!revalidate||scope.isGlobal||!/^AGENT-[0-9a-f-]{36}$/.test(batchCode)):!recognizedBatch.test(batchCode)) ||
      typeof profileId !== 'string' || !profileId.trim() || profileId === 'all' || profileId.length > 191 ||
      typeof totalQuantity !== 'number' || !Number.isInteger(totalQuantity) || totalQuantity < 1 || totalQuantity > 25000 ||
      (templateId != null && (typeof templateId !== 'string' || !templateId.trim() || templateId.length > 191))) {
    throw voucherInputError('بيانات الدفعة غير صالحة.');
  }
  const stock = () => readPrintStock({ batchCode, profileId,...(agent?{agentId:scope.userId}:{}) }, scope, null);
  const first = await stock();
  if (first.rows.length !== totalQuantity || first.stockVersions.size !== totalQuantity ||
      first.rows.some(v => v.batchCode !== batchCode || v.profileId !== profileId)) throw changed();
  const batch = await prisma.voucherIssueBatch.findUnique({ where: { batchCode } });
  if (!batch || batch.batchCode!==batchCode || batch.total !== totalQuantity || batch.issued !== batch.total) throw changed();
  if (batch.printCount && body?.reprint !== true) {
    throw voucherInputError('سبق تجهيز الدفعة. استخدم إعادة الإخراج لنفس الكروت بعد مراجعة النسخ السابقة.', 'CONFLICT');
  }
  const snapshot = JSON.parse(batch.profileSnapshot);
  if (snapshot.transferred) throw voucherInputError('نُقلت كروت من الدفعة. استخدم الطباعة حسب الباقة الحالية من قائمة المخزون.');
  const profile = await prisma.hotspotProfile.findUniqueOrThrow({ where: { id: profileId } });
  const routerId = first.rows[0].routerId;
  const { resolvePrintTemplate } = await import('./voucher-issue-layout');
  const explicit = typeof templateId === 'string' ? templateId : null;
  if(profileId.startsWith('plan-')&&!snapshot.designId)throw voucherInputError('لم يُثبت تصميم لهذا الإصدار.');
  const original = templateId === '@original' || !!snapshot.designId || batch.printCount > 0;
  if(original&&templateId&&templateId!=='@original'){
    // Explicit reprint requests must refer to an accessible current template.
    // The immutable design still wins, including after a template revision.
    await resolvePrintTemplate(prisma, profile, routerId, explicit);
  }
  if (snapshot.designId && snapshot.designId!==batch.printDesignId) throw changed();
  const template = original
    ? batch.printDesignId ? await prisma.voucherPrintDesign.findUnique({ where: { id: batch.printDesignId } }) : null
    : await resolvePrintTemplate(prisma, profile, routerId, explicit);
  // A default from a different NAS must not supply another owner's artwork.
  if (!scope.isGlobal && template && 'routerId' in template && template.routerId &&
      (template.routerId !== routerId || !scope.allowedRouterIds?.includes(template.routerId))) {
    throw voucherInputError('القالب خارج نطاق الطباعة المسموح.');
  }
  if (!template || ('isActive' in template && !template.isActive) || !template.backgroundImage || !template.visualConfig) {
    throw voucherInputError('اختر قالب صورة نشطًا أو اربط الباقة بقالب من المصمم المرئي.');
  }
  const a4 = (template.visualConfig as Record<string, unknown>).a4 || {};
  const router = routerId && await prisma.router.findUnique({ where: { id: routerId }, select: { name: true } });
  const network = (router && router.name) || (await prisma.company.findFirst({ select: { name: true } }))?.name || 'حضرموت راديوس';
  // Administrative PDF jobs have no authenticated agent to disclose.
  const common = {agentContact:agent?authorizedContact:'',network,...printFields(snapshot)};
  const evidence=await outputEvidence(first.rows);
  const records=first.rows.map(voucher=>({voucher,...evidence(voucher)}));
  records.sort((a,b)=>(a.position??0)-(b.position??0));
  const { bytes, design } = await renderCardPdf(records.map(({voucher,serial,pointName}) => ({
    voucher,template,common:{...common,network:pointName??network,usageScope:voucher.usageBinding?.snapshot.label??''},serial,
  })), 'a4');
  const last = await stock();
  if (last.rows.length !== totalQuantity ||
      first.rows.some(v => first.stockVersions.get(v.code) !== last.stockVersions.get(v.code))) throw changed();
  const visualConfig = JSON.parse(JSON.stringify({ size: design.size, items: design.items, mode: design.mode, fit: design.fit, a4 })) as Prisma.InputJsonObject;
  const backgroundImage = template.backgroundImage;
  const designId = createHash('sha256').update(JSON.stringify([template.name, visualConfig])).update(backgroundImage).digest('hex');
  await retryVoucherTransaction(() => prisma.$transaction(async tx => {
    if(revalidate)await revalidate(tx);
    if ('routerId' in template) {
      // Live artwork only. A NAS override or default can change while rendering
      // without changing the original template's row. Re-resolve precedence
      // under the same transaction that claims output, even for a global user.
      const current = await tx.hotspotProfile.findUniqueOrThrow({
        where: { id: profileId }, select: { id: true, voucherTemplateId: true },
      });
      const effective = await resolvePrintTemplate({
        routerProfileTemplate: tx.routerProfileTemplate,
        voucherTemplate: tx.voucherTemplate,
      }, current, routerId, explicit);
      if (effective.id !== template.id || effective.routerId !== template.routerId ||
          +effective.updatedAt !== +template.updatedAt) throw changed();
    }
    await protectOutput(tx,last.rows);
    if (!batch.printDesignId) await tx.voucherPrintDesign.upsert({
      where: { id: designId }, update: {},
      create: { id: designId, name: template.name, backgroundImage, visualConfig },
    });
    const claimed = await tx.voucherIssueBatch.updateMany({
      where: { batchCode, printCount: batch.printCount, issued: totalQuantity, total: totalQuantity },
      data: { printDesignId: batch.printDesignId ?? designId, printCount: { increment: 1 }, lastPdfAt: new Date() },
    });
    if (claimed.count !== 1) throw changed();
    await tx.activityLog.create({data: {
      userId: scope.userId, username: scope.username || scope.userId, userRole: scope.role,
      module: 'voucher', action: batch.printCount ? 'VOUCHER_PDF_REPRINT' : 'VOUCHER_PDF',
      description: 'تجهيز ملف كروت', metadata: JSON.stringify({ batchCode, designId:batch.printDesignId??designId, totalQuantity, attempt: batch.printCount + 1 }),
    }});
  }, {timeout: 20000, isolationLevel: 'Serializable'}));
  return bytes;
}

type PdfCard = {
  template: { id: string; visualConfig: unknown; backgroundImage: string | null };
  voucher: { code: string; voucherType: string; password: string | null; snapshotSellingPrice: number | null };
  serial: string;
  common: { usageScope?:string; agentContact: string; network: string; profile: string; validity: string; quota: string; duration: string };
};

async function prepareLayout(doc: PDFKit.PDFDocument, template: PdfCard['template'], paper: string) {
  if (!template.visualConfig) throw voucherInputError('احتفظ بقالب HTML الأصلي وأنشئ نسخة مرئية لمعاينتها واعتمادها بصيغة PDF.');
  const config = template.visualConfig as Record<string, unknown>;
  let design;
  try {
    const { size, items, mode, fit } = config;
    design = parseCardDesign({ version: 1, name: 'PDF', size, items, mode, fit,
      background: designImageFromDataUrl(template.backgroundImage) });
  } catch { throw voucherInputError('راجع مواضع العناصر وصورة الخلفية في المصمم ثم احفظ القالب.'); }
  const fields = new Set(design.items.map(i => i.field));
  if (!fields.has('username')) {
    throw voucherInputError('أضف رقم الكرت وكلمة المرور المستقلة عند الحاجة إلى القالب.');
  }
  const { width, height } = design.size;
  const a4 = (config.a4 || {}) as Record<string, number>;
  const roll = paper === '58' || paper === '80';
  const pageWidth = roll ? Number(paper) : 210;
  const scale = roll ? Math.min(1, (pageWidth - 4) / width) : 1;
  const pageHeight = roll ? height * scale + 4 : 297;
  const grid = pdfGrid(width,height,a4,roll);
  if (!grid) throw voucherInputError('راجع أبعاد الكرت وهوامش A4.');
  const {gap,cols,rows}=grid;
  const margin = roll ? 2 / scale : grid.margin;
  const image = design.background && await sharp(Buffer.from(design.background.base64, 'base64'), { limitInputPixels: 16000000 })
    .rotate().resize(Math.round(width * 12), Math.round(height * 12), { fit: design.fit, background: '#fff' })
    .flatten({ background: '#fff' }).png().toBuffer();
  const bg = image && (doc as unknown as { openImage(data: Buffer): Buffer }).openImage(image);
  return { design, fields, cols, rows, width, height, gap, margin, bg, pageWidth, pageHeight, scale,grid };
}

// PDFKit 0.13 caches words separately, breaking Arabic word order and
// moving spaces to the wrong side. Shape each directional run as a unit.
// Cairo's required ligatures otherwise reverse letter pairs in ToUnicode.
// This version of fontkit supports feature maps in addition to the typed tag list.
const arabicOptions: PDFKit.Mixins.TextOptions = {
  lineBreak: false,
  features: { rlig: false, kern: false } as unknown as PDFKit.Mixins.TextOptions['features'],
};

function drawArabicLabel(doc: PDFKit.PDFDocument, text: string, x: number, y: number,
  w: number, h: number, fontPt: number, alignment: number, scope: boolean, advances: Map<string, number>) {
  // Names may contain LTR router identifiers, addresses and multi-digit numbers.
  // Preserve their logical order, including the separators in a list of IDs.
  const split = (line:string) => line.split(/([\p{Script=Latin}\p{N}]+(?:[-./:+،,_ ]+[\p{Script=Latin}\p{N}]+)*)/u).filter(Boolean);
  // All runs here use Cairo at identical shaping settings. Cache advances
  // per document only. Never store voucher credentials or share tenant data.
  let pointSize = fontPt;
  const measure = (run: string) => {
    const key = pointSize + '/' + run;
    const previous = advances.get(key);
    if (previous !== undefined) return previous;
    const value = doc.widthOfString(run, arabicOptions);
    if (advances.size < 512) advances.set(key, value);
    return value;
  };
  const inset = scope ? Math.min(0.5 * mm, w / 20) : 0;
  const contentWidth = w - 2 * inset;
  const lineHeight = doc.currentLineHeight();
  const width = (line:string) => split(line).reduce((sum, run) => sum + measure(run), 0);
  const whole = width(text);
  let lines = [text];
  let scale = Math.min(1, contentWidth / whole, h / lineHeight);
  // Fit long frozen destination lists without splitting a router identifier.
  // Compute a shared point size at the original scale, then shape each line.
  if (whole > contentWidth && fontPt * scale < 5) {
    const words = text.split(' ');
    const widths = words.map(width), gap = measure(' ');
    for (let count=2; count<=Math.min(6,words.length); count++) {
      if (h/(lineHeight*count) <= scale) break;
      const candidate:string[]=[];
      let start=0, remaining=widths.reduce((a,b)=>a+b,0);
      for (let left=count; left>1; left--) {
        let end=start+1, used=widths[start];
        const target=remaining/left;
        while (words.length-end>=left && used+widths[end]/2<=target) used+=widths[end++];
        candidate.push(words.slice(start,end).join(' '));
        remaining-=used;
        start=end;
      }
      candidate.push(words.slice(start).join(' '));
      const widest=Math.max(...candidate.map(width),gap);
      const ratio=Math.min(1, contentWidth/widest, h/(lineHeight*count));
      if (ratio>scale) {scale=ratio;lines=candidate;}
    }
  }
  pointSize = fontPt * scale;
  doc.fontSize(pointSize);
  const step = doc.currentLineHeight();
  const top = y + (h - step * lines.length) / 2;
  lines.forEach((line, row) => {
    const runs=split(line);
    const widths = runs.map(measure);
    const total = widths.reduce((sum, part) => sum + part, 0);
    let right = x + inset + (contentWidth - total) * alignment + total;
    runs.forEach((run, index) => {
      right -= widths[index];
      doc.text(run, right, top+row*step, arabicOptions);
    });
  });
}

/** Share each template image across pages. Preserve selection order and start
 * a new sheet when the dimensions or template change. No issuance or settlement. */
export async function renderCardPdf(cards: PdfCard[], paper: string) {
  if (process.env.VOUCHER_PDF_ENABLED==='false') throw voucherInputError('تجهيز PDF متوقف مؤقتًا. تبقى الكروت الصادرة محفوظة.');
  if (!cards.length) throw changed();
  let firstDesign: ReturnType<typeof parseCardDesign>;
  const font = await readFile('public/fonts/Cairo-Regular.ttf').catch(() => readFile('backend/public/fonts/Cairo-Regular.ttf'));
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0 });
  doc.registerFont('Arabic', font);
  const bold = await readFile('public/fonts/Cairo-Bold.ttf').catch(() => readFile('backend/public/fonts/Cairo-Bold.ttf'));
  doc.registerFont('ArabicBold', bold);
  const boldAdvances = new Map<string, number>();
  let pages = 0;
  doc.on('pageAdded', () => { pages++; });
  const advances = new Map<string, number>();
  const chunks: Buffer[] = [];
  let bytes = 0;
  doc.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes <= 96 * 1024 * 1024) chunks.push(chunk);
  });
  const complete = new Promise<void>((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  try {
    const cache = new Map<string, Awaited<ReturnType<typeof prepareLayout>>>();
    let previous = '', pageIndex = 0;
    for (const [index, { voucher: v, serial, template, common }] of cards.entries()) {
      let layout = cache.get(template.id);
      if (!layout) {
        layout = await prepareLayout(doc, template, paper);
        cache.set(template.id, layout);
      }
      const { design, fields, cols, rows, width, height, margin, bg, pageWidth, pageHeight, scale } = layout;
      if (previous !== template.id) {
        previous = template.id;
        pageIndex = 0;
      }
      if (index % 100 === 0) await yieldTurn();
      if (bytes > 96 * 1024 * 1024) throw voucherInputError('حجم الملف كبير. استخدم الطباعة المجزأة.');
      const pos = pageIndex++ % (cols * rows);
      if (!pos) doc.addPage({ size: [pageWidth * mm, pageHeight * mm], margin: 0 });
      doc.save().scale(scale);
      const point='position' in layout.grid ? layout.grid.position(pos) : {x:(pageWidth/scale-width)/2,y:margin};
      const x0=point.x*mm, y0=point.y*mm;
      if (bg) doc.image(bg, x0, y0, { width: width * mm, height: height * mm });
      const pass = resolveVoucherPrintPassword(v.voucherType, v.code, v.password);
      if (!pass.valid) throw changed();
      if (pass.mode === 'different' && !fields.has('password')) throw voucherInputError('أضف كلمة المرور المستقلة إلى القالب.');
      const values = { ...common, usageScope:common.usageScope??'', username: v.code, password: pass.passwordDisplay,
        serial, price: String(v.snapshotSellingPrice ?? 'غير مثبت') };
      for (const item of design.items) {
        const x = x0 + item.x * mm, y = y0 + item.y * mm, w = item.width * mm, h = item.height * mm;
        if (item.field === 'qr') {
          drawQr(doc, pass.mode === 'username_only' ? v.code : v.code + ':' + pass.passwordDisplay, x, y, w, h);
          continue;
        }
        const text = item.field === 'custom' ? item.text : values[item.field];
        if (!text) continue;
        const latin = /^[ -~]+$/.test(text);
        const family = item.fontFamily === 'monospace' ? 'Courier' : 'Helvetica';
        doc.font(latin && !item.fontFamily?.startsWith('Cairo') ? family + (item.bold ? '-Bold' : '') : item.bold ? 'ArabicBold' : 'Arabic').fontSize(item.fontPt);
        const alignment = item.align === 'center' ? .5 : item.align === 'right' ? 1 : 0;
        if (/\p{Script=Arabic}/u.test(text) && item.field !== 'username' && item.field !== 'password') {
          doc.save().rect(x, y, w, h).clip().fillColor(item.color);
          drawArabicLabel(doc, text, x, y, w, h, item.fontPt, alignment, item.field === 'usageScope', item.bold ? boldAdvances : advances);
          doc.restore();
          continue;
        }
        const scale = Math.min(1, w / doc.widthOfString(text), h / doc.currentLineHeight());
        doc.fontSize(item.fontPt * scale);
        const offset = (w - doc.widthOfString(text)) * alignment;
        doc.save().rect(x, y, w, h).clip().fillColor(item.color)
          .text(text, x + offset, y + (h - doc.currentLineHeight()) / 2, { lineBreak: false }).restore();
      }
      doc.restore();
    }
    firstDesign = cache.get(cards[0].template.id)!.design;
  } finally {
    doc.end();
    await complete;
  }
  if (bytes > 96 * 1024 * 1024) throw voucherInputError('حجم الملف كبير. استخدم الطباعة المجزأة.');
  return { bytes: Buffer.concat(chunks), pages, design: firstDesign };
}
