#!/bin/sh
# Run on the router after plan --full. Use a private netns, controller and ubus.
# Only the published bus, reconcile executable and LED write mode are substituted.
set -eu
base=/tmp/prism-rehearsal
src=$base/tree/usr/share/prism
cd "$src"
ucode -S -e '
import * as a from "./mod/api.uc";
import * as w from "./mod/weave.uc";
import * as k from "./mod/kernel.uc";
import * as st from "./mod/strands.uc";
import * as s from "./lib/series.uc";
import * as id from "./mod/identity.uc";
import * as wf from "./mod/wifi.uc";
import * as tun from "./mod/tunnel.uc";
import * as cfgmod from "./lib/config.uc";
import * as fs from "fs";
let lane={ down:{now:500000}, up:{now:0}, bucket:{tokens:1000000} }, load={wan:lane};
w.update_buckets(load,1,1250000); assert(lane.bucket.tokens==1000000);
lane.up.now=2000000; w.update_buckets(load,0.5,1250000); assert(lane.bucket.tokens==625000);
lane.up.now=4000000; w.update_buckets(load,1,1250000); assert(lane.bucket.tokens==0);
lane.up.now=0; w.update_buckets(load,0.25,1250000); assert(lane.bucket.tokens==312500 && lane.bucket.state=="cooling");
let strands=[{dev:"a",id:1},{dev:"b",id:2},{dev:"c",id:3}];
let even=w.compose({policy:"even"},strands,{},7,[]);
assert(join(",",sort(even))=="1,1,1,2,2,3,3");
let harv=w.compose({policy:"harvest",strand_kbit:0},strands,{a:{down:{now:1200000,rate:1150000},up:{now:0,rate:0},bucket:{tokens:50000}}},12,[]);
assert(length(harv)==12 && !(1 in harv),"depleted policed bucket must receive 0 harvest slots");
let lat_day=w.compose({policy:"harvest",strand_kbit:0},[{dev:"a",id:1,ttfb:0.018},{dev:"b",id:2,ttfb:0.021},{dev:"c",id:3,ttfb:0.024}],{},18,[]);
assert(join(",",sort(lat_day))=="1,1,1,1,1,1,2,2,2,2,2,2,3,3,3,3,3,3","daytime low-RTT strands must share harvest slots evenly");
let lat_eve=w.compose({policy:"harvest",strand_kbit:0},[{dev:"a",id:1,ttfb:0.018},{dev:"b",id:2,ttfb:0.022},{dev:"c",id:3,ttfb:0.280}],{},18,[]);
let c_slots=length(filter(lat_eve,(x)=>x==3)), a_slots=length(filter(lat_eve,(x)=>x==1));
assert(c_slots>0 && c_slots<=4 && a_slots>=7,"latency-aware harvest failed to damp 280ms slow-path strand");
// Verify TTFB spike damping, MPTCP evening-jitter stickiness, and VIP CIR/dwell hysteresis.
let spk = st.smooth_ttfb(0.15, 1.18);
assert(spk > 0.15 && spk < 0.25, "single SYN retransmit spike must be damped");
let mpool=[];
for (let i=1;i<=10;i++) push(mpool,{dev:i==1?"wan":"vwan"+(i-1),id:i,role:"primary",ip:"10.0.0."+i,gw:"10.0.0.1",http:204,ttfb:i<=4?0.95:0.15,loss:i==3?0.25:0});
let cur_eps=map(slice(mpool,2,8),(x)=>({id:x.id,dev:x.dev,address:x.ip,subflow:true}));
let kept=k.mptcp_candidates({site:{aggregate:true},weave:{vip:[2|0x100]},health:{healthy:mpool}},cur_eps);
assert(join(",",map(kept,(x)=>x.id))=="3,4,5,6,7,8","mptcp churned on transient timeout or evening wave jitter");
mpool[2].loss=0.45;
let evicted=k.mptcp_candidates({site:{aggregate:true},weave:{vip:[2|0x100]},health:{healthy:mpool}},cur_eps);
assert(!(3 in map(evicted,(x)=>x.id)),"mptcp failed to evict persistently lossy strand");
mpool[2].loss=0.25;
let vip_load={ vwan1:{ down:{now:560000,rate:560000}, up:{now:0,rate:0}, bucket:{tokens:1000000} } };
let vip_kept=w.select_vip(mpool,vip_load,{"3":true},[2|0x100],{cir:1250000,aggregate:true});
assert(vip_kept[0]==(2|0x100),"vip flapped on 4.5Mbps load or evening jitter");
vip_load.vwan1={ down:{now:800000,rate:820000}, up:{now:0,rate:0}, bucket:{tokens:900000} };
let vip_dwell=w.select_vip(mpool,vip_load,{"3":true},[2|0x100],{cir:1250000,aggregate:true,dwell_active:true});
assert(vip_dwell[0]==(2|0x100),"vip ignored dwell cooldown on non-severe load");
let vip_moved=w.select_vip(mpool,vip_load,{"3":true},[2|0x100],{cir:1250000,aggregate:true,dwell_active:false});
assert(vip_moved[0]!=(2|0x100),"vip failed to move off congested strand after dwell");
vip_load.vwan1={ down:{now:1400000,rate:1150000}, up:{now:0,rate:0}, bucket:{tokens:100000} };
let vip_sev=w.select_vip(mpool,vip_load,{"3":true},[2|0x100],{cir:1250000,aggregate:true,dwell_active:true});
assert(vip_sev[0]!=(2|0x100),"vip failed to evacuate saturated strand during dwell");
// Non-severe moderate load (!load_ok) should stay put when best has < 35 score advantage (prevents 142ms->138ms flips).
let peers=[
	{dev:"vwan11",id:12,role:"primary",ip:"10.0.0.12",gw:"10.0.0.1",http:204,ttfb:0.138,loss:0},
	{dev:"vwan12",id:13,role:"primary",ip:"10.0.0.13",gw:"10.0.0.1",http:204,ttfb:0.142,loss:0},
];
let peer_load={
	vwan11:{ down:{now:480000,rate:480000}, up:{now:0,rate:0}, bucket:{tokens:600000} },
	vwan12:{ down:{now:480000,rate:480000}, up:{now:0,rate:0}, bucket:{tokens:200000} },
};
let vip_margin=w.select_vip(peers,peer_load,{},[13|0x100],{cir:1250000,aggregate:true,dwell_active:false});
assert(vip_margin[0]==(13|0x100),"vip ping-ponged across near-equal peers on cooling bucket");
w.remember([13],[13|0x100]);
assert(w.vip_dwell_active(w.vip_changed_at()+60) && !w.vip_dwell_active(w.vip_changed_at()+w.VIP_DWELL_SEC),"shared vip dwell timestamp mismatch");
let h=s.create(3); for(let i=1;i<=5;i++) s.add(h,i,i*2,i,i>=3?{b:i}:{a:i},{});
let hist=s.dump(h,2); assert(join(",",hist.ts)=="4,5" && join(",",hist.strands.a)=="0,0" && join(",",hist.strands.b)=="4,5");
let mac="02:00:00:00:00:01", ip="10.200.0.2", p={anchor_mac:mac,macs:[{mac}],policy:"auto",fp:{last_ip:ip}};
let tel={leases:{}, neigh:{by_ip:{}}, radio:{}, fdb:{}};
let pairs=()=>id.compute_verified_pairs({profiles:[p]},tel);
assert(!length(pairs())); tel.radio[mac]={}; tel.neigh.by_ip[ip]={mac,active:false}; assert(length(pairs())==1);
tel.leases["02:00:00:00:00:02"]={ip}; assert(!length(pairs()));
tel.leases={[mac]:{ip}}; assert(length(pairs())==1); p.policy="block"; assert(!length(pairs()));
let connections=[];
for (let i=0; i<1000; i++) push(connections,{id:i,metadata:{sourceIP:"10.200.0.2"},download:i});
let top=a.tunnel_flows(connections); assert(length(top)==400 && top[0].key==999 && top[-1].key==600);
let m=a.methods({cfg:()=>({}),snapshot:()=>({}),load:()=>({}),pattern:()=>[],history:()=>h,devices:()=>[],interval:()=>1,proxies:()=>null,selected:()=>{},rules:()=>[],tunnel_flows:()=>[],tunnel_sampled:()=>0,now:()=>1,kick:()=>{},reload:()=>{}});
assert(m.configure.call({args:{}}).ok==false && m.select.call({args:{name:""}}).ok==false,"empty configure/select must fail cleanly");
let cfg=json(fs.readfile("/tmp/prism-rehearsal/run/plan/mihomo.yaml")), groups={};
assert(cfg["keep-alive-idle"]==30 && cfg["keep-alive-interval"]==15,"mihomo keep-alive mismatch");
for(let g in cfg["proxy-groups"]) {groups[g.name]=g;assert(g.type=="select" && !("DIRECT" in g.proxies) && !("REJECT" in g.proxies));}
assert(groups["TW-HOME"] && cfg.rules[-1]=="MATCH,REJECT");
let links=filter(cfg.listeners,(l)=>l.type=="tproxy"), ports={};
for(let l in links){let rs=filter(cfg.rules,(r)=>index(r,"IN-NAME,"+l.name+",")==0); assert(length(rs)==1 && groups[split(rs[0],",")[2]] && !ports[l.port] && l.udp); ports[l.port]=true;}
let sdns=fs.readfile("/tmp/prism-rehearsal/run/plan/smartdns.conf") ?? "";
assert(index(sdns,"speed-check-mode none")>=0 && index(sdns,"speed-check-mode tcp:")<0,"smartdns must disable direct TCP speed-check probes");
let rhosts=tun.load_relays(cfgmod.load()).hosts ?? [];
for (let h in rhosts) {
	assert(index(sdns,"nameserver /"+h+"/cn")>=0,"relay host missing cn nameserver pin: "+h);
	assert(index(sdns,"nftset /"+h+"/")<0,"relay host must not carry domestic nftset: "+h);
}
// Verify wifi.uc per-AP survey-freeze (even while up==true), 15s debounce, and single-radio reload.
let wst={}, wstat={ radio0:{ interfaces:[{ ifname:"phy0-ap0" }] }, radio1:{ interfaces:[{ ifname:"phy1-ap0" }] } };
let aps=["phy0-ap0","phy1-ap0"], tick=1000, a0=50000, a1=80000;
let pfn=(d)=>d=="phy0-ap0" ? { up:true, active:a0 } : { up:true, active:a1 };
assert(!wf.eval_guard(aps,wst,tick,pfn,()=>wstat));
// Rapid kick burst (<15s) must not advance strikes even if active_time has not changed.
assert(!wf.eval_guard(aps,wst,tick+5,pfn,()=>wstat) && (wst.dev_strikes["phy0-ap0"] ?? 0)==0,"rapid kick false-struck wifi guard");
// Freeze phy0-ap0 while phy1-ap0 advances normally (up==2): 3 strikes >=15s apart triggers radio0 only.
a1+=15000; assert(!wf.eval_guard(aps,wst,tick+15,pfn,()=>wstat) && wst.dev_strikes["phy0-ap0"]==1);
a1+=15000; assert(!wf.eval_guard(aps,wst,tick+30,pfn,()=>wstat) && wst.dev_strikes["phy0-ap0"]==2);
a1+=15000; let wact=wf.eval_guard(aps,wst,tick+45,pfn,()=>wstat);
assert(wact && wact.radio=="radio0" && wact.cmd=="wifi reload \x27radio0\x27" && index(wact.reason,"phy0-ap0:survey_frozen")>=0,"wifi guard failed to isolate frozen radio0");
// Cooldown suppresses immediate repeat recovery; multi-band outage triggers full wifi reload after cooldown.
let pboth=()=>({ up:false, active:null });
assert(!wf.eval_guard(aps,wst,tick+60,pboth,()=>wstat));
assert(!wf.eval_guard(aps,wst,tick+75,pboth,()=>wstat));
assert(!wf.eval_guard(aps,wst,tick+90,pboth,()=>wstat),"wifi guard ignored 600s recover cooldown");
let wall=wf.eval_guard(aps,wst,tick+660,pboth,()=>wstat);
assert(wall && wall.radio==null && wall.cmd=="wifi reload","multi-band failure must trigger full wifi reload");
print("CONTROL_OK bucket, 0-slot shield, hysteresis, wifi guard, relay cn DNS, history wrap, lease reassignment, ",length(links)," isolated listeners\n");
'
PRISM_ETC="$base/etc" PRISM_RUN="$base/run" PRISM_UCI="$base/uci" ucode -S "$src/prism.uc" provision --dry >/dev/null
tmp=$(mktemp -d /tmp/prism-daemon-test.XXXXXX)
ns=prism-test-$$
buspid= httppid= daemonpid=
cleanup() {
    for p in $daemonpid $httppid $buspid; do kill "$p" 2>/dev/null || true; done
    wait || true
    ip netns del "$ns"
    rm -rf "$tmp"
}
ip netns add "$ns"
trap cleanup EXIT
ip -n "$ns" link set lo up
ip netns exec "$ns" nft -f "$base/run/plan/ruleset.nft"
ip netns exec "$ns" nft -f "$base/run/plan/guard.nft"
mkdir "$tmp/run" "$tmp/etc" "$tmp/web" "$tmp/uci"
cp -r "$base/etc/state" "$tmp/etc/"
ln -s /etc/prism/relays.json "$tmp/etc/relays.json"
cp "$base/uci/prism" "$tmp/uci/prism"
ln -s "$src/lib" "$src/mod" "$tmp/"
printf 'fixture' >"$tmp/etc/controller.secret"
# Verify Mode A sub-80ms fast_admit (enrolled vs unknown MAC) and guard.plan split-set self-heal.
PRISM_RUN="$tmp/run" PRISM_ETC="$tmp/etc" PRISM_UCI="$tmp/uci" ip netns exec "$ns" ucode -S -e '
import * as fs from "fs";
import * as core from "./lib/core.uc";
import * as config from "./lib/config.uc";
import * as id from "./mod/identity.uc";
import * as guard from "./mod/guard.uc";
let store = id.load_store() ?? { version: 1, next_port: 61236, profiles: [] };
let test_mac = "02:aa:bb:cc:dd:01", unk_mac = "02:aa:bb:cc:dd:99", test_ip = "10.200.0.77";
store.profiles = [ ...filter(store.profiles, (p) => p.anchor_mac != test_mac), {
	uid: "fast_test", anchor_mac: test_mac, alias: "FastTest", group_name: "FastTest [" + test_mac + "]",
	port: 63999, policy: "auto", macs: [ { mac: test_mac, seen: time(), src: "manual" } ], fp: {}
} ];
id.save_store(store);
core.sh("nft flush set inet prism verified_pairs; nft flush set inet prism_guard verified_pairs");
assert(id.record_dhcp({ action: "add", mac: unk_mac, ip: "10.200.0.99" }));
assert(!id.fast_admit({ action: "add", mac: unk_mac, ip: "10.200.0.99" }), "unknown MAC must never fast_admit");
assert(id.record_dhcp({ action: "add", mac: test_mac, ip: test_ip }));
assert(id.fast_admit({ action: "add", mac: test_mac, ip: test_ip }), "enrolled MAC must fast_admit");
assert(index(core.sh("nft list set inet prism_guard verified_pairs").out, test_mac + " . " + test_ip) >= 0, "guard set missing fast_admit pair");
assert(index(core.sh("nft list set inet prism verified_pairs").out, test_mac + " . " + test_ip) >= 0, "prism set missing fast_admit pair");
core.sh("nft flush set inet prism_guard verified_pairs");
let cfg = config.load(), pair_str = test_mac + " . " + test_ip;
fs.writefile(core.RUN + "/guard.nft", guard.render_rules(cfg, { identity: { sets: { direct: [], block: [] }, pairs: [ pair_str ] }, relay_ports: [] }, false));
fs.writefile(config.path("guard.nft"), fs.readfile(core.RUN + "/guard.nft"));
let gp = guard.plan({ cfg, identity: { sets: { direct: [], block: [] }, pairs: [ pair_str ] }, relay_ports: [] });
assert(gp && gp.pairs_text && index(gp.pairs_text, pair_str) >= 0, "guard.plan failed to detect flushed live kernel verified_pairs");
store.profiles = filter(store.profiles, (p) => p.uid != "fast_test");
id.save_store(store);
fs.unlink(config.path("guard.nft"));
// Verify core.event() >256KB atomic rotation executes cleanly under ucode -S (no forward-ref crash).
let ev_log = core.RUN + "/events.log", seed = [];
for (let i = 0; i < 6500; i++) push(seed, sprintf("%d TEST line %05d padding-0123456789abcdef", 1790000000 + i, i));
assert(fs.writefile(ev_log, join("\n", seed) + "\n") > 256000);
core.event("ROTATE_OK verified");
let ev_st = fs.stat(ev_log), ev_txt = fs.readfile(ev_log) ?? "";
assert(ev_st && ev_st.size > 100000 && ev_st.size < 200000 && index(ev_txt, "ROTATE_OK verified") >= 0, "core.event rotation failed");
fs.unlink(ev_log);
print("FAST_ADMIT_AND_GUARD_HEAL_OK\n");
'
# Construct a 4097-byte (4096 + trailing newline) /connections fixture to guard
# against the ucode json(file) chunk-boundary "Trailing garbage" bug.
ucode -S -e '
import * as fs from "fs";
let prefix = "{\"downloadTotal\":123456,\"uploadTotal\":123,\"connections\":[{\"id\":\"fixture\",\"metadata\":{\"sourceIP\":\"10.200.0.2\",\"destinationIP\":\"203.0.113.10\",\"destinationPort\":\"443\",\"network\":\"tcp\",\"host\":\"";
let suffix = "\"},\"download\":7,\"upload\":2}]}\n";
let pad = 4097 - length(prefix) - length(suffix);
let body = prefix + replace(sprintf("%" + pad + "s", ""), / /g, "a") + suffix;
assert(length(body) == 4097);
fs.writefile(ARGV[0], body);
' "$tmp/web/connections"
printf '{"proxies":{"TW-HOME":{"now":"fixture","all":["fixture"]}}}' > "$tmp/web/proxies"
printf '{"lan_ip":"127.0.0.1","weave":{"slots":0},"strands":[{"dev":"wan","id":1,"healthy":true}],"tunnel":{"running":true,"restored":true,"pid":"%s"}}' "$(pidof mihomo)" > "$tmp/run/status.json"
sed -e 's|const PRISM = "/usr/sbin/prism";|const PRISM = "/bin/true";|' -e 's|^let bus = ubus.connect();|let bus = ubus.connect(getenv("TEST_BUS"));|' -e '/^core.init_dirs();/i core.set_mode({ dry: true });' "$src/prismd.uc" > "$tmp/prismd.uc"
cd "$tmp"
export STAGED_VERSION="$src/VERSION"
ubusd -s "$tmp/ubus.sock" >"$tmp/bus.log" 2>&1 & buspid=$!
ip netns exec "$ns" uhttpd -f -h "$tmp/web" -p 127.0.0.1:9090 >"$tmp/http.log" 2>&1 & httppid=$!
export PRISM_RUN="$tmp/run" PRISM_ETC="$tmp/etc" PRISM_UCI="$tmp/uci" TEST_BUS="$tmp/ubus.sock"
ip netns exec "$ns" ucode -S "$tmp/prismd.uc" >"$tmp/daemon.log" 2>&1 & daemonpid=$!
for i in $(seq 1 10); do
    sleep 1
    if ! kill -0 "$daemonpid" 2>/dev/null; then cat "$tmp/daemon.log"; exit 1; fi
    ubus -s "$TEST_BUS" call prism status >"$tmp/status" 2>/dev/null || continue
    [ "$(jsonfilter -i "$tmp/status" -e '@.telemetry.branches.tunnel.down_bytes')" = 123456 ] || continue
    [ "$(jsonfilter -i "$tmp/etc/state/device_relays.json" -e '@._tw_home')" = fixture ] || continue
    ubus -s "$TEST_BUS" call prism connections >"$tmp/warm"
    [ "$(jsonfilter -i "$tmp/warm" -e '@.sampled.direct')" = 0 ] || break
done
cat "$tmp/daemon.log"
ubus -s "$TEST_BUS" call prism status >"$tmp/status"
ubus -s "$TEST_BUS" call prism diagnostics >"$tmp/diag"
ubus -s "$TEST_BUS" call prism events '{"limit":20}' >"$tmp/events"
ubus -s "$TEST_BUS" call prism connections >"$tmp/conns"
ubus -s "$TEST_BUS" call prism tunnel >"$tmp/tunnel"
ubus -s "$TEST_BUS" call prism rules >"$tmp/rules"
ubus -s "$TEST_BUS" call prism devices >"$tmp/devices"
ubus -s "$TEST_BUS" call prism connections >"$tmp/repeat"
ucode -S -e '
import * as fs from "fs";
let get = (p) => json(fs.readfile(p));
let status = get("status"), flows = get("conns"), diag = get("diag"), ev = get("events");
assert(status.version == trim(fs.readfile(getenv("STAGED_VERSION"))));
assert(status.telemetry.branches.tunnel.down_bytes == 123456);
assert(status.daemon && status.daemon.sampled_ts > 0 && status.sys.mem_total_kb > 0, "live host/daemon telemetry missing");
assert(diag.host && diag.daemon && diag.events && diag.window_24h && diag.qos_drops, "diagnostics payload incomplete");
assert(type(ev.events) == "array" && type(ev.summary?.by_tag) == "array", "events summary missing");
assert(flows.connections[0].key == "fixture" && flows.sampled.tunnel > 0 && flows.sampled.direct > 0);
let repeated = get("repeat").sampled;
assert(repeated.direct == flows.sampled.direct && repeated.tunnel == flows.sampled.tunnel);
assert(get("tunnel").tw_home == "fixture", "selector missing from ubus");
assert(get("etc/state/device_relays.json")._tw_home == "fixture", "selector missing from disk");
assert(length(get("rules").rules) > 5 && length(get("devices").devices) > 0);
'
printf '{"downloadTotal":3,"uploadTotal":1,"connections":[]}' >"$tmp/web/counters.new"
mv "$tmp/web/counters.new" "$tmp/web/connections"
for i in $(seq 1 10); do
    sleep 1
    ubus -s "$TEST_BUS" call prism status >"$tmp/reset"
    [ "$(jsonfilter -i "$tmp/reset" -e '@.telemetry.branches.tunnel.down_bytes')" != 3 ] || break
done
ubus -s "$TEST_BUS" call prism connections >"$tmp/after"
ucode -S -e '
import * as fs from "fs";
let get = (p) => json(fs.readfile(p));
let status = get("reset"), t = status.telemetry.branches.tunnel;
assert(t.reachable && t.down_bytes == 3 && t.up_bytes == 1 && t.down_bps == 0 && t.up_bps == 0);
let after = get("after");
assert(after.sampled.tunnel > get("conns").sampled.tunnel && !length(after.connections));
print("PRIVATE_UBUS_OK ", status.version, " cached reads, selector persistence, counter reset\n");
'
