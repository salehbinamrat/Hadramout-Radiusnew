// The receipt binds every part to the same server-issued reference. A retry
// starts at the last unacknowledged part, including when a response was lost.
export async function issueStockParts(
  order: {batchCode: string; total: number; payload: object},
  acknowledged: number,
  send: (body: object) => Promise<unknown>,
  progress: (completed: number) => void,
) {
  const {batchCode,total,payload} = order;
  if(!Number.isInteger(total)||total<=2000||total>25000||!Number.isInteger(acknowledged)||
    acknowledged<0||acknowledged>=total||acknowledged%2000)throw Error('كمية غير صالحة');
  for(let offset=acknowledged;offset<total;offset+=2000){
    const part=1+offset/2000;
    const n=Math.min(total-offset,2000);
    const receipt=await send({...payload,batchCode,total,stockOnly:true,part}) as Record<string,unknown>;
    if(!receipt||receipt.batchCode!==batchCode||receipt.part!==part||receipt.count!==n||
      receipt.totalQuantity!==total||!Number.isSafeInteger(receipt.issued)||
      Number(receipt.issued)<offset+n||Number(receipt.issued)>total||
      receipt.remaining!==total-Number(receipt.issued))throw Error('إيصال غير مطابق');
    progress(offset+n);
  }
}
