import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectReport,planGateway,defaults} from '../frontend/src/lib/cloud-gateway.ts';
const tool=fileURLToPath(new URL('./radiusplus-gateway.py',import.meta.url));
function run(...args){
  const child=spawnSync('python3',['-I','-B',...args],{encoding:'utf8',timeout:8000});
  assert.equal(child.error,undefined);
  return child;
}
test('read-only Linux gateway checker and dashboard agree on private tunnel status',()=>{
  const output=run('-c',String.raw`
import sys,runpy,json
check=runpy.run_path(sys.argv[1])["check"]
calls=[]
samples={"listen-port":"51820","allowed-ips":"row-one\t10.242.31.2/32\nrow-two\t10.242.31.3/32 192.168.71.1/32",
         "latest-handshakes":"row-two\t0\nrow-one\t1776999990","transfer":"row-two\t0\t0\nrow-one\t99\t37"}
def read(*args):
    calls.append(args)
    if args==("ip","-j","-4","address","show","dev","hrwg"):
        return json.dumps([{"ifname":"hrwg","flags":["UP"],"addr_info":[{"local":"10.242.31.1","prefixlen":32}]}])
    assert args[:3]==("wg","show","hrwg") and len(args)==4 and args[3] in samples
    return samples[args[3]]
check.__globals__.update(read=read,forwarding=lambda:True)
check.__globals__["time"].time=lambda:1777000000
print(json.dumps(check("hrwg")))
assert len(calls)==8
for field,value in [("allowed-ips","row-one 0.0.0.0/0\nrow-two 10.1.1.1/32"),("allowed-ips","row-one 10.242.31.2/32\nrow-two 10.242.31.2/32"),("transfer","row-one 0 0"),("latest-handshakes","row-one 1\nrow-two 1777000001")]:
    old=samples[field]
    samples[field]=value
    try: check("hrwg")
    except ValueError: pass
    else: raise AssertionError()
    samples[field]=old
`,tool);
  assert.equal(output.status,0,output.stderr);
  assert.doesNotMatch(output.stdout,/row-one|row-two|key|endpoint/i);
  const devices=planGateway({...defaults,host:'9.9.9.9',sites:[{kind:'relay',slot:'3',nas:'192.168.71.1'}]});
  const status=inspectReport(output.stdout,devices,1777000001);
  assert.equal(status.active,1);assert.equal(status.recent,1);
  assert.equal(status.missing,0);assert.equal(status.healthy,false);
});
test('gateway rejects changed assignments, address, forwarding or port during a sample',()=>{
  const result=run('-c',String.raw`
import runpy,sys,json
check=runpy.run_path(sys.argv[1])["check"]
base="alpha 10.242.31.2/32 192.168.71.1/32\nbeta 10.242.31.3/32"
same="beta 10.242.31.3/32\nalpha 192.168.71.1/32 10.242.31.2/32"
swap="beta 10.242.31.2/32 192.168.71.1/32\nalpha 10.242.31.3/32"
def sample(change):
    finished=False
    def read(*args):
        nonlocal finished
        if args[0]=="ip":
            local="10.242.31.9" if finished and change=="ip" else "10.242.31.1"
            return json.dumps([{"ifname":"hrwg","flags":["UP"],"addr_info":[{"local":local,"prefixlen":32}]}])
        if args[-1]=="listen-port": return "5555" if finished and change=="port" else "51820"
        if args[-1]=="allowed-ips": return base if not finished else (swap if change=="swap" else same)
        if args[-1]=="latest-handshakes": return "alpha 0\nbeta 0"
        assert args[-1]=="transfer"
        finished=True
        return "beta 1 2\nalpha 0 0"
    check.__globals__.update(read=read,forwarding=lambda:not(finished and change=="forward"))
    return check("hrwg")
assert sample(None)["peers"][0]["rx"] is False
for change in ["swap","port","ip","forward"]:
    try: sample(change)
    except ValueError: continue
    raise AssertionError(change)
`,tool);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,'');
});

test('malformed interface never produces a status report',()=>{
  const child=run(tool,'check','../../bad');
  assert.equal(child.status,1);
  assert.equal(child.stdout,'');
  assert.doesNotMatch(child.stderr,/Traceback|bad/);
});


test('route preflight detects overlaps across tables without exporting inventory',()=>{
  const child=run('-c',String.raw`
import sys,runpy,json
check=runpy.run_path(sys.argv[1])["route_check"]
routes=[{"dst":"default"},{"dst":"172.26.0.0/20"},{"dst":"10.242.31.128/25","table":100}]
def read(*args):
    assert args==("ip","-j","-4","route","show","table","all")
    return json.dumps(routes)
check.__globals__["read"]=read
assert check("10.242.31.0/24")=={"version":1,"subnet":"10.242.31.0/24","overlapCount":1,"clear":False}
routes.pop()
assert check("10.242.31.0/24")["clear"]
routes.append({"dst":"10.0.0.0/8"})
assert not check("10.242.31.0/24")["clear"]
for bad in ["0.0.0.0/0","8.8.8.0/24","10.242.31.1/24","10.242.0.0/16"]:
    try: check(bad)
    except ValueError: pass
    else: raise AssertionError()
routes.append({})
try: check("10.242.31.0/24")
except KeyError: pass
else: raise AssertionError()
`,tool);
  assert.equal(child.status,0,child.stderr);
  assert.equal(child.stdout,'');
});

test('a local peer review detects key reuse, route changes and missing post-change traffic without exporting identifiers',()=>{
  const output=run('-c',String.raw`
import sys,runpy,json
review=runpy.run_path(sys.argv[1])["review"]
routes=[{"dst":"default","dev":"eth0"},{"dst":"10.242.31.3","dev":"hrwg"}]
def read(*args):
    assert args==("ip","-j","-4","route","show","table","all")
    return json.dumps(routes)
review.__globals__["read"]=read
def sample(rows,at=2000):
    mapping={}
    for key,addrs in rows.items():
        mapping[key]={"allowed":addrs,"age":3,"rx":True,"tx":True}
    return {"version":1,"local":"10.242.31.1","port":51820,"forward":False,
            "peers":list(mapping.values()),"at":at},mapping
site=["10.242.31.3"]
relay=["10.242.31.4","192.168.71.1"]
first=sample({"old-peer":relay,"other-peer":site},1900)
rotated={"other-peer":site,"new-peer":relay[::-1]}
def check(mode,after):
    snapshots=iter([first,after])
    review.__globals__["snapshot"]=lambda iface:next(snapshots)
    return review("hrwg",mode,relay[0],lambda:None)
def removed():
    return check("revoke",sample({"other-peer":site}))
print(json.dumps([check("rotate",sample(rotated)),removed()]))
assert removed()["change"]["routeStatus"]=="clear"
for row,expected in [
    ({"dst":relay[0],"dev":"hrwg","table":123},"present"),
    ({"dst":relay[1]+"/32","dev":"hrwg"},"present"),
    ({"dst":"192.168.71.0/24","dev":"hrwg"},"present"),
    ({"dst":"default","dev":"hrwg"},"present"),
    ({"dst":"10.242.31.0/24","nexthops":[{"dev":"eth0"},{"dev":"hrwg"}]},"present"),
    ({"dst":"10.242.31.0/24","multipath":[{"dev":"hrwg"}]},"present"),
    ({"dst":"10.242.31.0/24","nhid":5},"unknown"),
    ({"dst":"10.242.31.0/24","type":"blackhole"},"clear"),
    ({"dst":relay[0],"dev":"eth0"},"clear"),
    ({"dst":"invalid"},"unknown"),
    ({},"unknown"),
]:
    routes.append(row)
    assert removed()["change"]["routeStatus"]==expected
    routes.pop()
routes.clear()
assert removed()["change"]["routeStatus"]=="unknown"
def unavailable(*args):
    raise OSError("private route data")
review.__globals__["read"]=unavailable
assert removed()["change"]["routeStatus"]=="unknown"
def reject(mode,after):
    try: check(mode,after)
    except ValueError: return
    raise AssertionError("unsafe review")
for bad in [
    {"other-peer":site,"old-peer":relay},
    {"other-peer":site,"old-peer":["10.242.31.6"],"new-peer":relay},
    {"other-peer":site,"new-peer":[relay[0]]},
    {"new-peer":relay,"different-peer":site},
    {"new-peer":relay,"other-peer":site+["10.242.31.6"]},
    {"new-peer":relay,"other-peer":site,"third-peer":["10.242.31.6"]},
]:
    reject("rotate",sample(bad))
reject("rotate",sample(rotated,1899))
reject("revoke",sample(rotated))
reject("revoke",sample({"other-peer":site+relay}))
for k,val in [("age",None),("age",100),("rx",False),("tx",False)]:
    after=sample(rotated)
    after[1]["new-peer"][k]=val
    reject("rotate",after)
for k,val in [("port",51000),("local","10.242.31.9"),("forward",True)]:
    after=sample(rotated)
    after[0][k]=val
    reject("rotate",after)
`,tool);
  assert.equal(output.status,0,output.stderr);
  assert.doesNotMatch(output.stdout,/old-peer|new-peer|other-peer|key|endpoint/i);
  const [rotated,revoked]=JSON.parse(output.stdout);
  const site={kind:'v7',slot:'3',nas:''};
  const plan=sites=>planGateway({...defaults,hosting:'aws',existing:'192.168.71.0/24',host:'9.9.9.9',sites});
  const original=plan([site,{kind:'relay',slot:'4',nas:'192.168.71.1'}]);
  const reduced=plan([site]);
  const read=(report,devices)=>inspectReport(JSON.stringify(report),devices,2002);
  assert.equal(read(rotated,original).change.mode,'rotate');
  assert.equal(read(rotated,original).healthy,true);
  assert.equal(read(revoked,reduced).change.mode,'revoke');
  assert.equal(read(revoked,reduced).healthy,true);
  assert.equal(revoked.version,3);
  assert.equal(revoked.change.routeStatus,'clear');
  assert.doesNotMatch(output.stdout,/hrwg|eth0|private route/);
  assert.throws(()=>read(rotated,reduced));
  assert.throws(()=>read(revoked,original));
  assert.throws(()=>read({...rotated,change:{...rotated.change,before:1999}},original));
  assert.throws(()=>read({...rotated,change:{...rotated.change,other:'secret'}},original));
  const revokeGroup=allowed=>read({...revoked,change:{...revoked.change,allowed}},reduced);
  assert.equal(revokeGroup(['10.242.31.254']).healthy,true);
  for(const group of [
    ['10.242.31.0'],['10.242.31.2'],['10.242.31.3'],['10.242.31.255'],
    ['10.242.31.4','10.242.31.5'],['10.242.31.4','192.168.71.1','192.168.71.2'],
  ])assert.throws(()=>revokeGroup(group),group.join(','));
  assert.throws(()=>read({...revoked,change:{...revoked.change,mode:'invalid'}},reduced));
  assert.throws(()=>read({...revoked,version:1},reduced));
});
