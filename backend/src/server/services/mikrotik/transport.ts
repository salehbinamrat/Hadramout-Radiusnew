// A saved API-SSL account is also used by session, accounting and profile tools.
// Never send its login over a raw socket when a caller omits the TLS option.
export function routerOsTls(port:number|null|undefined) {
  return port===8729 ? {tls:{rejectUnauthorized:true}} : {};
}

export async function withRouterDeadline<T>(operation:Promise<T>,ms=7500,onTimeout?:()=>void):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([operation,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{onTimeout?.();reject(new Error('RouterOS timeout'))},ms);
    })]);
  }finally{clearTimeout(timer)}
}
