// Convert the decimal text, never a floating point product, to signed BIGINT bytes.
export const units = { B:1n, KB:1000n, MB:1000000n, GB:1000000000n, TB:1000000000000n,
  KiB:1024n, MiB:1048576n, GiB:1073741824n, TiB:1099511627776n };
export function quotaBytes(input:string, unit:string) {
  const value=input.trim().replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace('٫','.');
  if (!Object.hasOwn(units,unit) || !/^\d{1,19}(?:\.\d{1,19})?$/.test(value)) return null;
  const [whole,fraction='']=value.split('.');
  const scaled=BigInt(whole+fraction)*units[unit as keyof typeof units], divisor=10n**BigInt(fraction.length);
  const bytes=scaled/divisor;
  if(scaled%divisor || bytes<1n || bytes>9223372036854775807n)return null;
  return bytes.toString();
}
export function exactQuota(bytes:string|number, preferred?:string|null) {
  if(typeof bytes==='number'&&!Number.isSafeInteger(bytes))throw new RangeError('عدد البايتات غير دقيق');
  const b=BigInt(bytes);
  if(preferred&&Object.hasOwn(units,preferred)&&b>0n){
    const size=units[preferred as keyof typeof units];
    const fraction=String(b%size * 10n**40n / size).padStart(40,'0').replace(/0+$/,'');
    if(fraction.length<=19)return {value:String(b/size)+(fraction?'.'+fraction:''),unit:preferred};
  }
  for(const unit of [preferred,'TiB','TB','GiB','GB','MiB','MB','KiB','KB','B']){
    if(unit && Object.hasOwn(units,unit)){
      const size=units[unit as keyof typeof units];
      if(b>0n && b%size===0n)return {value:String(b/size),unit};
    }
  }
  return {value:String(b),unit:'B'};
}
