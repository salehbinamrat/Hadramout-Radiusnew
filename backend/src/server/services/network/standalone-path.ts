// Manual enrollment is opt-in at creation. It requires the local tunnel owner,
// the exact remote public key, fresh traffic and independent return paths.
type Observation = {ok:boolean;live?:unknown;sites?:unknown};
export function pinnedPath(probe:Observation,hub:string,targets:string[]){
  const live=probe.live as Record<string,unknown>|undefined;
  const sites=probe.sites as Record<string,{returnRouteReady:boolean;inAllowedIps:boolean}>|undefined;
  const age=live?.siteHandshakeAgeSec;
  return Boolean(probe.ok && live?.interfaceUp===true && live.localIp===hub && live.peerMatched===true &&
    typeof age==='number' && Number.isInteger(age) && age>=0 && age<=180 &&
    targets.length>0 && targets.every(ip=>sites?.[ip]?.returnRouteReady===true && sites[ip].inAllowedIps===true));
}
