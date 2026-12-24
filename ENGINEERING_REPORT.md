# Prism 5.8.0 engineering report

Redmi AX6000, 18 November 2026. Repository base `dac9c99`. The live system reported Linux 6.12.103, 100 Mbps full duplex, 488,996 kB total RAM, 76,428 kB initially available, zero swap and both firewall offload flags at zero. Runtime events were in `/tmp/prism/events.log`. The event history included 21 → 19 → 21 healthy strands. Four named-counter JSON parse errors were present in the retained system log.

| Finding | Change and evidence |
|---|---|
| Several postrouting lookups incremented the same per-strand counter. HTB class drops missed drops at the fq_codel leaves. | One WAN membership lookup now accounts each transmitted packet. The namespace test compared that counter with an independent postrouting counter. QoS reads leaf drops and class overlimits separately. |
| Sub-CIR traffic could deplete virtual burst credit. Latency also counted as probe failure. | Integrate delivered bytes and elapsed CIR separately in each direction, bound credit at 1 MB and weight by available capacity. A changed lease must pass its 204 probe. The first transient timeout on a confirmed path no longer submits portal credentials. VIP selection accounts for active MPTCP endpoints. |
| Device discovery spawned repeated ip processes. A regular conntrack scan read around 770 KiB every two seconds. Controller reads competed with the sampler. | Native rtnetlink reduced the eight-device scan from 111–115 ms to 6.7–7.1 ms in the initial paired run. Strand counters run every second. Controller and QoS samples run about every four seconds. The privileged flow view requests one background scan, retains the largest 400 rows per source and returns monotonic sample times. A cold call returned in 0.8 ms, with 40 live direct rows available after 141 ms. |
| Relay IP 18.176.216.3 also belonged to the domestic set. Historical IPs and independently updated guard and admission sets could disagree with lease ownership. | Match relay protocol and port, divert remaining relay ports before domestic lookup, and update guard and datapath together. Preserve the forced-domain entries during table rebuild. Current DHCP and LAN evidence determines admitted pairs. Lease changes take effect at the next completed reconciliation. Per-device listeners enforce IN-NAME routing and manual relay choices are persisted after controller acceptance. |
| The existing shaper allowed large bursts and queue memory on a shared 100 Mbps port. Generous socket defaults and conntrack limits competed with Mihomo on a swapless system. | Retain 95 Mbps WAN and 90 Mbps LAN shaping. HTB allows approximately 4 ms of burst at these rates. Each direction has 2.25 MiB of configured fq_codel memory across three classes. Reduce socket defaults, cap autotuned TCP buffers at 8 MiB and conntrack at 65,536 entries. The namespace shaper converged at both 95 and 9 Mbps. |

The kernel still owns connection placement and NAT state. Six MPTCP endpoints and five additional subflows limit per-connection overhead. Independent 10 Mbps hard shapers would discard the authorized burst allowance. Separate nft reads were retained because batching set-list requests on the installed nft returned incomplete results. Production forwarding, sysctls and services remained untouched. End-to-end throughput, loaded latency and steady-state memory under the new settings require a deployed comparison.

## Verification

Run these commands from the repository root in Git Bash. Local checks completed with `version OK: 5.8.0`, 69 LF-clean text files and exact ACL coverage of all 21 methods. Node and shell syntax checks exited zero.

```bash
set -e
git diff --check
./tools/version.sh --check
find prism/www/prism/js -name '*.js' -print0 | xargs -0 -n1 node --check
for f in tools/{rehearse,test-privacy-netns,test-backend,version}.sh; do bash -n "$f"; done
python - <<'PY'
from pathlib import Path
import json, re
texts = [p for p in Path("prism").rglob("*") if p.is_file() and b"\0" not in p.read_bytes()]
assert all(b"\r" not in p.read_bytes() for p in texts)
api = Path("prism/usr/share/prism/mod/api.uc").read_text(encoding="utf-8")
acl = json.loads(Path("prism/usr/share/rpcd/acl.d/prism.json").read_bytes())
methods = set(re.findall(r"^\t\t(\w+): \{$", api, re.M))
grants = {m for role in acl.values() for access in ("read", "write")
          for m in role.get(access, {}).get("ubus", {}).get("prism", [])}
assert methods == grants
print("LF_OK", len(texts), "ACL_OK", len(methods))
PY
```

The full plan reported 21 of 21 healthy and `OK  fail=0 warn=0`. The private ubus fixture passed history wraparound, burst-credit integration, largest-flow retention, lease reassignment, 11 isolated listener routes, saved selection, cached reads and counter reset. The privacy namespaces verified allowed traffic, zero WAN packets on blocked cases, one upload count, packet-only direct permission, service stop, first boot and fw4 include reload.

```bash
./tools/rehearse.sh plan --full
./tools/rsh 'sh -s' < tools/test-backend.sh
./tools/rsh 'sh -s' < tools/test-privacy-netns.sh
```

Strict compilation and module loads passed. Both nft files passed kernel validation, and Mihomo accepted the generated configuration. The generated rules placed forced ranges and domains before both domestic sets. SmartDNS used the loopback resolver and distinct domestic and tunnel sets. All 51 sysctl keys existed. The final namespace and scratch-directory checks produced no output. Standard rehearsal output is under `/tmp/prism-rehearsal/run/plan`.

```bash
./tools/rsh 'sh -s' <<'ROUTER'
set -e
d=/tmp/prism-rehearsal
p=$d/run/plan
cd "$d/tree/usr/share/prism"
for f in prism.uc prismd.uc bin/dhcp.uc; do ucode -S -c -o /dev/null "$f"; done
for f in lib/*.uc mod/*.uc portal/*.uc; do ucode -S -e "import * as m from './$f';"; done
nft -c -f "$p/guard.nft"
nft -c -f "$p/ruleset.nft"
SAFE_PATHS="$d/etc" "$d/run/mihomo" -t -d "$d/run" -f "$p/mihomo.yaml"
awk '/comment "(unverified-drop|relay-other-port|tunnel-range|tunnel-domain|domestic|domestic-domain|rest-tunnel)"/ {print NR,$NF}' "$p/ruleset.nft"
awk '/^bind |^server 127.0.0.1|^nftset / {print}' "$p/smartdns.conf"
n=0
while IFS='=' read -r key val; do
    case "$key" in ""|\#*) continue;; esac
    test -r "/proc/sys/$(echo "$key" | tr . /)"
    n=$((n+1))
done < "$d/tree/etc/sysctl.d/99-prism.conf"
echo "STRICT_LOAD_OK $n sysctls"
ip netns list
find /tmp -maxdepth 1 \( -name 'prism-daemon-test.*' -o -name 'prism-privacy.*' -o -name 'prism-probe.*' \) -print
ROUTER
```

<details>
<summary>On-router timing commands</summary>

The first command alternates installed and staged code, eight scans per batch. A repeat measured 116.0 and 103.6 ms installed, 6.7 and 6.7 ms staged. The second uses the staged API against read-only live conntrack and records the first reply and first completed direct sample.

```bash
./tools/rsh 'sh -s' <<'ROUTER'
set -e
cd /tmp/prism-rehearsal/tree/usr/share/prism && ucode -S -e 'import * as old from "/usr/share/prism/mod/devices.uc"; import * as fresh from "./mod/devices.uc"; import * as config from "./lib/config.uc"; let cfg=config.load(); let ms=()=>{let t=clock(true);return t[0]*1000+t[1]/1e6;}; for (let probe in [old.scan,fresh.scan,old.scan,fresh.scan]) {let start=ms(), rows;for(let i=0;i<8;i++) rows=probe(cfg);printf("%.1f ms/scan, %d devices\n",(ms()-start)/8,length(rows));}'
set -e; cd /tmp/prism-rehearsal/tree/usr/share/prism; ucode -S -e 'import * as a from "./mod/api.uc"; import * as u from "uloop"; import * as fs from "fs";u.init();let s=json(fs.readfile("/tmp/prism/status.json"));let now=()=>{let t=clock(true);return t[0]+t[1]/1e9;};let api=a.methods({snapshot:()=>s,now,tunnel_flows:()=>[],tunnel_sampled:()=>0});let start=now(), cold=api.connections.call();printf("cold reply %.1f ms\n",(now()-start)*1000);let timer=u.interval(20,()=>{let x=api.connections.call();if(x.sampled.direct){printf("%d direct rows, ready in %.0f ms\n",length(x.connections),(now()-start)*1000);for(let f in x.connections)assert(length(f.via));u.end();}});u.timer(5000,()=>{die("worker timeout");});u.run();'
ROUTER
```

</details>

## Post-deploy maintenance fix and verification

Following initial router deployment (`e08a659`), live `logread` surfaced a strict-mode forward call in `mod/tunnel.uc` (`sync_selected` calling `persist_selected` before its export declaration). Moving `persist_selected` ahead of `sync_selected` and adding `usr/share/prism/bin` to the `tools/deploy.sh` rollback archive resolved this (`f7b8a1f`). Full local checks, rehearsal, `test-backend.sh`, `test-privacy-netns.sh`, `./tools/deploy.sh` (`DEPLOY_OK`, `OK  fail=0 warn=0`), live `tunnel.sync_selected`, and post-deploy `ubus` / `logread` checks all passed (`21/21` healthy, `mptcp_subflows=5`).

## Final comprehensive audit & v5.8.1 hardening (20 November 2026)

Live router telemetry, syslog (`logread`), `/tmp/prism/events.log`, `tc -s qdisc`, and full backend/frontend audit surfaced and resolved the following production findings:

| Finding | Root cause | Fix |
|---|---|---|
| `controller /connections: Trailing garbage after JSON data` in live `logread` (8+ times/day) | `ucode`'s `json(file_handle)` throws when a JSON file ends on a 4096-byte chunk boundary followed by Mihomo's trailing `\n` (`len % 4096 == 1`), reproduced deterministically at 4097 / 8193 / 16385 bytes. | `prismd.uc` now seeks and reads `file.read("all")` before calling `json(raw)`; regression-tested with an exact 4097-byte fixture in `tools/test-backend.sh`. |
| 277 MPTCP endpoint teardowns in 24h & `@vip_lane` bouncing 3x in 24 min | Shared-wire external HTTP probe (`connect.rom.miui.com`) evening wave jitter (79–203 ms) exceeded `ttfb_ceil = max(min+60ms, 1.6x)`, and a single transient timeout (`loss=0.25`) exceeded `keepable < 0.22`. | Relaxed MPTCP eviction hysteresis (`keepable < 0.30`, `ttfb_ceil = max(min+250ms, 3.0x)`) and VIP sticky TTFB hysteresis (`max(min+120ms, 2.2x)`) while keeping entry sorting strict. |
| `fq_codel 10:` (VIP class `1:10`) hit `drop_overmemory 34` on `br-lan` | 64 KB GSO superpackets (`maxpacket 64890`) saturated `memory_limit 256Kb` in 3–4 skbs. | Raised `1:10` `memory_limit` to `512 KiB` (`2.50 MiB` per direction). |
| Passing `doctor` checks displayed failure error strings in UI (`SmartDNS query timeout`, `wan at 100 Mbit has no shaper`, etc.) | `doctor.uc` attached failure-only `detail` strings unconditionally even when `ok == true`. | Emit failure hints only when `!ok` and concise positive status when `ok`. |
| Subnormal IEEE-754 `loss` (`9.88e-324`) in `status`; offline Wi-Fi clients reported `"link": "wired"` | Unclamped EWMA decay in `strands.uc`/`prismd.uc`; `devices.scan()` defaulted offline entries to `"wired"`, shadowing `p.fp.media` in `identity.view()`. | Clamp tiny EWMA values to `0`; prefer remembered `p.fp.media` when a device is offline. |
| Backend hardening (`core.uc`, `config.uc`, `facts.uc`, `api.uc`, `prism.uc`, `wifi.uc`, `lan_probe.lua`, `deploy.sh`) | Unreleased flock on throw; non-atomic `events.log` trim; `site_store` overwriting multi-gateway lists; `facts.neighbour` shelling out to `ip`; `api.configure` null crash on missing `set`; `deploy.sh` ignoring ucode syntax errors and leaving `/tmp/prism/plan`. | Added `try/catch` lock release, atomic log rotation, gateway list preservation, native `rtnl` lookup, argument guards, shell quoting, and deploy preflight/cleanup hardening. |
| Frontend completeness (`blueprint.js`, `clients.js`, `main.js`, `api.js`, `dom.js`, `spectrum.js`, `index.html`) | Missing `relay-other-port` rule label/mint color/13th skeleton slot; `config-panel` stuck unauthenticated after logout/re-login; stale `131072` conntrack & `2s` placeholders; cold connections 4s wait; outdated v5.0 formula; missing `res.ok` check. | Added full 13-rule classify parity, cleared `dataset.sig` on logout, added 260 ms warm-up poll for cold/stale direct conntrack reads, updated formulas/defaults, and synced `v5.8.1` cache-busters. |

## Router & network observability expansion (v5.9.0, 20 November 2026)

Added end-to-end router/network telemetry, actionable event analytics, and live heartbeat supervision without flash wear or subprocess overhead:

- **Live 4s host & daemon telemetry (`host.uc`, `prismd.uc`, `api.uc`)**: Pure `/proc` + `/sys` sampling of CPU %, SoftIRQ %, SoC temperature (`cpu-thermal`), 1/5/15m load averages, available/total RAM, conntrack count/max, WAN PHY link/speed/carrier-flaps/errors/drops, plus `prismd` uptime, sample timestamp, and `reconcile` latency/failure counters.
- **24-hour minute-resolution ring buffer & `diagnostics` RPC (`prismd.uc`, `api.uc`, `acl.d/prism.json`)**: Bounded 1440-entry RAM ring buffer rolling up 1h and 24h peak throughput, RTT/canary avg & max, CPU/thermal peaks, minimum free RAM, minimum healthy strands, and QoS drop deltas.
- **Actionable state-transition events & summary (`core.uc`, `kernel.uc`, `strands.uc`, `tunnel.uc`, `prismd.uc`)**: Upgraded `MPTCP` and `STRANDS` logs to explicit device deltas (`+vwan5 -vwan12`, `-vwan15`), added `@vip_lane` switch, `TUNNEL` canary recovery, `MIHOMO` controller reachability, `RECONCILE` fail/slow/recovery, `DAEMON` start, and hysteresis-guarded `SYS` (thermal/RAM/conntrack) & `WAN` link/flap edge events; added `prism events --summary`, `prism events --tag`, and `prism report [json]`.
- **Dashboard heartbeat watchdog & diagnostics UI (`api.js`, `main.js`, `dom.js`, `blueprint.js`, `index.html`, `layout.css`, `components.css`)**: Added `AbortController` RPC timeouts, live/stale/offline heartbeat indicator in the footer and top doctor badge (with background-tab grace), clickable 24h event-category filter chips in `SESSION LOG`, real RAM/CPU/temperature readout on `21-UPLINK`, and a full Live/1H/24H Observability panel with one-click diagnostic report copy inside the `體檢 / UCI` modal.

## 3-day production telemetry tuning (v5.9.1, 23 November 2026)

After 3 days 2 hours (`5,810` reconcile passes, `0` failures, 24h peak `80.4 Mbps↓ / 91.2 Mbps↑`, `74 MB` min free RAM), live telemetry (`prism report`, `events.log`, `tc -s qdisc`, `/proc/net/netstat`) surfaced the following production bottlenecks and fixes:

| Finding | Root cause | Fix |
|---|---|---|
| 370 MPTCP endpoint changes in 3d (32 in 1h; `+186 RmSubflow` / `+114 MPRstTx` in 7.5 min) | Shared-wire evening upstream packet loss caused random +1.0s TCP SYN retransmits on `connect.rom.miui.com` probes; `0.35` EWMA pushed healthy strands over `ttfb_ceil = max(min+250ms, 3x)`. | Damped single-probe TTFB spikes in `strands.smooth_ttfb()` (`0.25` alpha with clamped single-sample jump) and widened active-endpoint `ttfb_ceil` to `max(min+1.5s, 6x)` in `kernel.uc` while preserving strict loss eviction (`>=30%`) and fresh-candidate ranking. |
| 453+ `@vip_lane` switches in 3d (7 in 35s at 15ms daytime RTT) + silent unlogged switches in `reconcile` | `load_ok` evicted VIP at 2 Mbps EWMA / 5.2 Mbps instant (20–52% of 10 Mbps CIR) on VIP's own traffic with zero cooldown; `reconcile` passed empty `load` and omitted `VIP` events. | Scaled `select_vip()` `load_ok` to CIR (60% EWMA / 85% instant / >25% burst bucket), added 90s minimum dwell with severe-load bypass (`prismd.uc`), relaxed shared-wire `aggregate` TTFB hysteresis, and emitted `VIP` events in `kernel.uc` when `reconcile` moves `vip_lane`. |
| `fq_codel` hit `drop_overmemory` on `wan 1:10` (`1991/1991`), `wan 1:20` (`384`), `br-lan 1:10` (`34/34`), `br-lan 1:20` (`501`) | `skb->truesize` of download-ACK floods plus 66 KB GSO superpackets on VIP flows (e.g. SSH port 22) exceeded `512 KiB` (`1:10`) and `1 MiB` (`1:20`). | Raised `fq_codel` `memory_limit` to `2 MiB / 4 MiB / 2 MiB` (`1:10` `limit 512p`) in `host.uc` and restricted `1:10` VIP classification in `prism.nft.ut` to `meta length <= 1500` so bulk GSO superpackets stay in `1:20`/`1:30`. |
| `reconcile` latency 5–9.5s (max 22.3s) delayed Mode A `@verified_pairs` reconnect admission (5–7s); 24h ring buffer drifted to `1416/1440` samples | 3-wave probe (`WAVE_SIZE=7`) serialized evening stalls; 2s/3s debounce stacked on top; 1s sampler overhead (`~1.017s/tick`) caused 61s minute buckets. | Increased probe `WAVE_SIZE` to `11` (2 waves), tightened `DEBOUNCE_MS` to `1000ms` (`300ms` follow-up) and `interface.*` trigger to `1500ms`, and aligned `record_minute()` to wall-clock minute boundaries. |
| Swapless RAM headroom & congested 2.4G (`50.7%` busy on `HE40`) | Unbounded Go heap bursts in Mihomo, 32k SmartDNS cache, and 40 MHz 2.4G width in hotel spectrum. | Added `GOMEMLIMIT=96MiB` in `init.d/prism`, set default SmartDNS `cache_size` to `16384` in `config.uc`, and provisioned `wireless.radio0.htmode = HE20` in `provision.json`. |

## Router-wide stability & resource optimization (v5.9.2, 9 December 2026)

Comprehensive live diagnostic audit after 66d uptime (`uptime=66d 23h`, `mem_min=32 MB` with 6× `SYS memory low` alerts, `93` `@vip_lane` switches/24h, `319` flash writes to `/etc/prism/guard.nft`, `29.06M` `reject_from_wan` hits / `5.7M` outgoing ICMP Unreachable packets, `75,667` CPU0 `softnet` drops, and `-38 dBm` 2.4 GHz co-channel interference on channel 1) identified and resolved:

| Finding | Root cause | Fix & measured impact |
|---|---|---|
| Swapless RAM pressure (`mem_min=32 MB`; SmartDNS `47.1 MB` RSS / `101.5 MB` peak `VmHWM`; Mihomo `91.9 MB` RSS / `129.8 MB` peak `VmHWM`; `nf_conntrack_max=65536`) | SmartDNS `cache_size=16384` + `prefetch=1` + 3d `serve-expired` caused large background heap spikes; Mihomo `GOMEMLIMIT=96MiB` without `GOGC` delayed sweeps until ~92–130 MB; conntrack ceiling was ~6× higher than 24h peak (`11,016`). | Tuned `config.uc` + `dns.uc` (`cache_size=4096`, `prefetch=0`, `serve_expired_ttl=86400`, 1h checkpoints), set `GOMEMLIMIT=72MiB GOGC=50` in `init.d/prism`, lowered `nf_conntrack_max=32768` in `99-prism.conf`, and cleaned orphan `PID 16809` + stale `mihomo.stat.json`. Post-deploy: SmartDNS `43.8 MB` peak `VmHWM`, Mihomo `54.4 MB` RSS/HWM, `123.9 MB` `MemAvailable`. |
| `@vip_lane` ping-pong (`87–93` switches/24h, `26s`/`36s` flips and `142ms -> 138ms` flips) | `weave.plan()` (45s `reconcile`) called `select_vip()` without `dwell_active` or live `load`, overriding `prismd`'s in-memory `vip_at` cooldown; minor load could move VIP even when `best` barely differed. | Persisted VIP election wall-clock timestamp in `/tmp/prism/vip.at` inside `weave.remember()`, enforced shared `VIP_DWELL_SEC=180` in both `weave.plan()` and `prismd.uc`, and added `<35` score-margin protection in `select_vip()`. |
| Flash wear on `/etc/prism/guard.nft` (`319` total writes; `13` in 24h) | Dynamic client `@verified_pairs` (Wi-Fi sleep/DHCP renewals) lived inline in `/etc/prism/guard.nft`, rewriting UBIFS on every client churn. | Split dynamic pairs into tmpfs `/tmp/prism/guard-pairs.nft` included via glob at the tail of static `/etc/prism/guard.nft` (`guard.uc` / `kernel.uc`), preserving boot `fail_open=0`, atomic `nft -f` updates, and live pairs across `fw4 reload`; added `split_guard` `fw4 reload` tests in `test-privacy-netns.sh`. |
| `fw4` WAN `REJECT` amplification (`29.06M` pkts / `5.7M` ICMP Unreachable TX), `19.48M` `Allow-IGMP`, `drop_invalid=1` drift | `wan` firewall zone kept default `input='REJECT'`, `Allow-IGMP` was enabled, and `provision.json` `@defaults[0].drop_invalid='0'` wasn't scoped to zone/rule selectors (`host.uc` only handled `@type[0]`). | Extended `host.uc` `provision()` selector matching (`@type[opt=val]`) with POSIX ERE and provisioned `wan` zone `input='DROP'`, `Allow-IGMP` `enabled='0'`, and `drop_invalid='0'` in `provision.json` (`fw4 -q check` OK, `input_wan` uses `drop_from_wan`). |
| CPU0-only `softnet_stat` drops (`75,667` on CPU0 vs `0` on CPUs 1–3) and 2.4 GHz channel 1 congestion (`49.5%` busy, `-38 dBm` neighbor) | `steer()` enabled `rps_cpus=f` across all CPUs on both physical NICs and stacked DSA/macvlan/bridge interfaces (`wan`, `vwan1..20`, `br-lan`), double/triple-queueing SKBs and hitting CPU0 (`mtk_eth` IRQ 133). | Steered hardware NICs (`eth0`, `phy0-ap0`, `phy1-ap0`) to CPU1–3 (`rps_cpus=e`, off CPU0) and zeroed redundant RPS (`0`) on stacked `lower_*` interfaces (`host.uc`); moved `radio0` to channel 6 (`2437 MHz HE20`) in `provision.json`. |

## Multi-dimensional network physics, zero-leak hardening & UX overhaul (v6.0.0, 15 December 2026)

Dual-agent live forensics at 72d 15h host uptime (`5d 15h` on v5.9.2) uncovered six structural network-experience and zero-leak defects directly in `/proc/net/nf_conntrack`, `/proc/net/netstat`, `tc -s qdisc`, `nft`, and `logread`, all resolved and empirically verified post-deploy (`DEPLOY_OK`, `43/43` doctor checks, `21/21` healthy, `26/26` netns privacy tests):

| Finding | Root cause | Fix & measured impact |
|---|---|---|
| Cleartext foreign `TCP SYN` leaks from router (`SYN_SENT src=192.168.148.33 dst=172.217.116.4:443 mark=0`, `529,709` `TCPSynRetrans`, SmartDNS `82.9 MB` `VmHWM`) & AliDNS SPOF | SmartDNS 48.4 treats `speed-check-mode` globally rather than per `-group cn`, overwriting `speed-check-mode none` and firing router-originated TCP SYNs to every resolved foreign IP; both `cn_upstream` entries used AliDNS. | Locked `cfg.dns.speed_check = "none"` in `config.uc`, removed the `-group cn` `speed-check-mode` line in `dns.uc`, added `smartdns_no_probe` to `doctor.uc`, and added DNSPod DoH (`https://1.12.12.12/dns-query doh.pub`, woven via `cn_doh_ips` in `output`). Post-deploy: `0` router `SYN_SENT` leaks across fresh foreign lookups (`wikipedia`/`reddit`/`ycombinator`); SmartDNS `VmHWM` dropped `-40.6 MB` (`82.9 -> 42.3 MB`), `MemAvailable` rose to `130 MB`. |
| `15.93M` MPTCP `RcvPruned`, `96,256` `TCPMemoryPressures` (`23.8h` total), `3.74M` `TCPRcvQDrop`, `1.50M` `TCPOFODrop`, plus idle-RTO `cwnd` collapse | `tcp_rmem`/`tcp_wmem` max (`8 MiB`) vs default `tcp_mem` (`5673 7566 11346` = `22/29.5/44 MiB`) starved 6-subflow MPTCP OFO reassembly; `tcp_slow_start_after_idle=1` reset persistent proxy/DoH sockets on every brief idle gap. | Tuned `99-prism.conf`: `tcp_slow_start_after_idle=0`, `tcp_mem=10240 14336 20480` (`40/56/80 MiB`), `rmem_max/wmem_max=4 MiB`, `tcp_rmem max=3 MiB`, `tcp_wmem max=2 MiB`, `tcp_notsent_lowat=32768` (all 52 sysctls verified active live). |
| In-flow TCP reordering (`7.65M` `TCPSACKReorder`), `1:10` ACK overflow (`14,755` `drop_overlimit`), HY2 multiplexed tunnel bulk demotion, and 50 MB gaming/VoIP VIP eviction | `postrouting` promoted all `<=256B` `ACK`-flagged TCP payload segments into `1:10`; `ct bytes >= 64 MB` demoted long-lived UDP tunnels to `1:30`; `ct bytes >= 50 MB` evicted long small-packet gaming/voice flows from VIP. | Restricted `1:10` TCP control strictly to `tcp flags & (syn \| fin \| rst) != 0 meta length <= 128`; kept UDP `@relay_ports` in `1:20` past 64 MB; switched VIP eviction (`kernel.uc`) to large-packet bulk only (`ct bytes >= 8000000 meta length > 800`) so `<=512B` gaming/VoIP stays in `1:10` indefinitely. |
| `@vip_lane` 10s–37s hopscotch (`29`/24h), `FLOOR=0.05` defeating 0-slot depleted-bucket shielding, and `25.4s` sequential `canary()` stalls | Bulk UDP handshakes `<800B` hijacked `@vip_lane`; `weave.plan()` re-elected VIP load-blind; `vip.at` used wall-clock `time()` polled from disk; `POLICIES.harvest` never returned `0`; `canary()` probed 5 groups sequentially (`5×5s`). | Added `@udp_vip_meter` (`<=400B`, `12/min burst 6`) in `prism.nft.ut`/`kernel.uc`; made `prismd` sole load-aware VIP optimizer (`preserve_valid: true` in `weave.plan()`), added token-deficit & decayed-peak scoring, monotonic RAM-cached `vip.at`, and `3`-tick sustained `severe_load` gate; added true `0`-slot depleted-bucket shield + `rel_loss` + fast burst onset in `harvest`; parallelized fallback `canary()` (`<=3.5s`) and micro-staggered `strands.probe()`. |
| 4–25s Mode A Wi-Fi reconnect blackhole, domestic `ICMP` (`44,276` `blocked-fallback` drops) & `100.64/10` blackhole, `packet_steering=2` RPS drift, and guard/block edges | DHCP reconnect waited for full `reconcile`; `prerouting` skipped `icmp` and treated `100.64/10` as `@local4`; `packet_steering=2` clobbered `rps_cpus`; `guard.uc` wrote flash before commit and didn't verify live kernel pairs; `block` profiles still bound Mihomo TProxy FDs. | Implemented `<80ms` `identity.fast_admit(ev)` in `bin/dhcp.uc` + lock-free `identity.fresh_pairs()` inside `kernel.apply_nft()` (`reconcile -> identity` lock order, 0ms TOCTOU); enabled domestic `ICMP` (live LAN ping `223.5.5.5` `9ms` PASS, foreign `8.8.8.8` blocked zero-leak) and removed `100.64/10` from `@local4`; set `packet_steering=0` with non-disruptive `packet-steering.uc 0`, per-CPU `eth0` `xps_cpus` (`1 2 4 8`), and idempotent AQL; hardened `guard.uc` inline validation/deferred commit/live-set self-heal; skipped `block` profile TProxy listeners in `tunnel.uc`. |
| Web Console UX, parity & efficiency (`www/prism/`, `api.uc`, `prismd.uc`) | No inline relay switcher for `TW-HOME` or devices despite backend `select` RPC; no offline profile forget; wrong `@vip_lane` `VIP端口` label & stale `65536` conntrack; pinned oscilloscope omitted upload; `dump_metrics` reported `61m`/`1441m`; `saveBootSnapshot` serialized every 1s. | Exposed `tw_home_choices` in `api.uc:tunnel` and multi-IP `ips[]` in `identity.view()`; wired native inline `TW-HOME` & per-device relay switchers + 2-click offline profile forget + multi-IP flow filter; fixed Blueprint `@vip_lane`/`DoT`/`32,768`/`1:10` labels; added wavelength-tinted dual download/upload oscilloscope traces; capped `dump_metrics` to exact `60m`/`1440m` without `0%` CPU partial ticks; throttled `saveBootSnapshot` to 10s. |

## Whole-router OS fusion, Wi-Fi 6 WMM/AQL alignment & frontier-tech audit (v6.1.0, 15 December 2026)

Expanded scope across the entire Redmi AX6000 ImmortalWrt 25.12 OS, `fw4`, `procd`, `mt7915e`/`hostapd`, GSO/GRO offload sizing, and frontier networking tech (`SukkaW/hikyaku`, TCP BBRv1, CAKE, zram). Deployed cleanly (`DEPLOY_OK`, `46/46` doctor checks, `27/27` netns tests, `provision` idempotent `nothing to do`):

| Finding | Root cause | Fix & measured impact |
|---|---|---|
| `S25packet_steering` wiped Prism RPS/RFS (`rps_cpus=0`, `rps_flow_cnt=0`) on every `vwan1..20` DHCP renewal | `/etc/init.d/packet_steering` triggered `packet-steering.uc 0` on `interface.*` and `firewall` reloads even with `network.globals.packet_steering='0'`. | Added `packet_steering`, `bridger`, `autoreboot` to `provision.json` `disable_services` and `arpbind` to `disable_only_services` (avoiding `arpbind stop`'s destructive all-interface ARP flush); added `host_steering_clean` to `doctor.uc`. |
| Shared hotel L2 (`192.168.128.0/19`, `50M` unsolicited drops) exposed by `fullcone=1` + WAN `Allow-Ping`/IPv6/IPSec/ISAKMP | `fw4` `fullcone=1` opened endpoint-independent inbound UDP DNAT holes behind upstream CGNAT while `Allow-Ping` revealed all 21 `vwan*` IPs. | Set `fullcone=0` and disabled `Allow-Ping`, `Allow-DHCPv6`, `Allow-MLD`, `Allow-ICMPv6-*`, `Allow-IPSec-ESP`, `Allow-ISAKMP` in `provision.json` + `privacy_no_fullcone` check in `doctor.uc`. Verified live `dstnat_wan` empty, `forward_wan` pure drop, and `input_wan` strictly `Allow-DHCP-Renew` (UDP/68) + `drop_from_wan`. |
| `S19bridger` per-packet eBPF tax across 6 interfaces (`0` bound PPE flows) with `bridge_local_tx=1` shaper/accounting bypass risk | Default ImmortalWrt `bridger` attached `bridger_input` BPF filters even with `flow_offloading=0`. | Disabled & stopped `bridger` via `provision.json`, detached leftover `clsact` filter on `phy0-ap0`, verified `ZERO_BRIDGER_BPF_OK` and `ZERO_BRIDGER_PROCS_OK`. |
| 64 KB GSO/GRO super-packets (`maxpacket 67770`, `5.24 ms` HoL serialization at 100M) + Wi-Fi 6 `aql_threshold=24000` us keeping `aql_limit_low` inactive + unaligned Wi-Fi WMM queues | `wan`/`vwan*` `gso_ipv4_max_size=65536` and `eth0`/`wan` `gro_ipv4_max_size=65536`; `aql_threshold=24000` exceeded 2–4 client pending airtime; `postrouting` never stamped IP DSCP for `hostapd` RFC 8325 `qos_map_set` (`ef -> AC_VO`, `cs4 -> AC_VI`, `0x01/lephb -> AC_BK`). | Added idempotent `clamp_gso()` in `host.uc` (`4500 B` = `0.36 ms` on `wan`/`vwan*`, `9000 B` on `br-lan` GSO & `eth0`/`wan` GRO at 10/100M, auto-restoring `65536` on gigabit); codified `aql_threshold=6000` us (`provision.json` + `host.uc` + `doctor.uc`); stamped downlink DSCP (`ef`/`cs4`/`0x01`) inside `acct_lan_down` (verified live `lan_ef=1, wan_dscp_dirty=0` in `test-privacy-netns.sh`) + symmetric inbound `oifname @lan` MSS 1440 clamp. |
| Swapless `/tmp` crash-core OOM bomb (`10-default.conf`: `core_pattern=/tmp/...core`, `suid_dumpable=2`) & `hikyaku`-inspired slow-path avoidance | Unbounded crash dumps into `tmpfs` RAM could OOM-kill the router and leak proxy secrets; `POLICIES.harvest` ignored evening per-strand TTFB outliers. | Overrode `kernel.core_pattern=\|/bin/false`, `fs.suid_dumpable=0`, and `net.ipv6.conf.{all,default}.forwarding=0` in `99-prism.conf` (all 56 sysctls verified); added damped latency-aware `ttfb_q` (`[0.35, 1.0]`) in `weave.uc:POLICIES.harvest` (tested in `test-backend.sh`). |

### Frontier-tech evaluation (evidence-based rejections)
- **`SukkaW/hikyaku` (rejected as standalone daemon; latency-aware slow-path avoidance fused natively)**: Zero censorship camouflage (author-stated non-goal; unusable across CN->overseas links), incompatible with third-party `TW-HOME` relays, user-space TCP-over-TCP mux suffers HoL blocking under 1 MB token-bucket tail-drop and collapses 21-strand burst fanning compared to kernel 6-subflow MPTCP (`JP-Lightsail-VLESS`).
- **TCP BBRv1 on router uplink (rejected)**: On `100M wire -> 10M CIR / 1.0 MB burst` token-bucket policers, BBRv1's `max_bw` filter mistakes the 1 MB burst at 100 Mbps for `BtlBw` and drives heavy policer tail-drop; tuned `cubic` (`tcp_slow_start_after_idle=0`, right-sized `tcp_mem`/`tcp_notsent_lowat`) tracks policed CIR cleanly.
- **`kmod-sched-cake`, `zram-swap`, `radio1 HE160 -> HE80`, and `uhttpd` `.gz` sidecars (rejected)**: CAKE breaks 21-macvlan `nat` host fairness and custom 3-band telemetry while GSO clamping + WMM DSCP fusion capture its core latency gains; `141+ MB` free RAM needs no swap jitter; `CN` regdb has zero DFS on ch 52–64 (`6.3%` busy, `2401.9 Mbps` MCS 11); live `curl -sI` confirmed `uhttpd` ignores `.gz` sidecars when raw files exist, so sidecar generation was reverted cleanly.

## Final long-term unattended maintenance hardening (v6.1.1, 15 December 2026)

A 90-minute post-deploy runtime audit (`+0` `TCPMemoryPressures`, `+0` `MPTcpExt.RcvPruned`, `0` errors/VIP flaps, `0 B/day` steady-state UBIFS writes) paired with a cold-boot, interface-flap, and multi-month maintenance deep dig surfaced and closed six latent failure modes before entering long-term maintenance:

| Finding | Root cause | Fix & measured impact |
|---|---|---|
| `>90`-day RTC-less power-cut cold-boot TLS/NTP brick + `ntpd` reload churn on `vwan*` renewals | Redmi AX6000 has no `/dev/rtc*`; `S00sysfixtime` derives boot time from `max(mtime(/etc/*))`; zero steady-state `/etc` writes plus hostname-only `system.ntp` (`use_dhcp=1`) would boot behind rotated 90-day certs (`portal.linkbroad.com`, DoH) while `ntpd` could not resolve NTP hostnames and reloaded on every `interface.*` DHCP event. | Added 7-day `/etc/prism/state/clock.anchor` touch in `prism.uc` gated on `now > 1760000000 && fs.stat("/var/state/dnsmasqsec")` (`<=52` writes/year); added UCI list support + `sysntpd reload` in `host.uc` and provisioned `system.ntp` `use_dhcp=0` + IP-literal `203.107.6.88` ahead of hostname peers in `provision.json`. |
| Headless Wi-Fi watchdog `survey_frozen` dead code & single-band blind spot | `wifi.uc:52` gated `frozen` behind `up == 0` (unreachable when `mt7915e` firmware hangs while `operstate == up`) and ignored single-band `5 GHz` drops while `2.4 GHz` stayed up; lacked a minimum elapsed interval against `kick()` bursts. | Rewrote `wifi.uc` guard with `MIN_CHECK_GAP=15s`, per-AP strike tracking (`STRIKES=3`, `RECOVER_GAP=600s`), and targeted per-radio `wifi reload '<radio>'` via `ubus` `network.wireless status` (regression-tested in `test-backend.sh`). |
| Live GTM relay entry IP (`222.79.111.92:54211`, `87%` of `TW-HOME` traffic) missing from `@relay4` & `@relay_ports` | `tunnel.uc` resolved relay hostnames via SmartDNS default group (`:5553` overseas DoH -> `.139`), diverging from Mihomo's `proxy-server-nameserver` (`cn_doh` -> `.92`) and failing offline before tunnel startup. | Emitted `nameserver /<host>/cn` (without `nftset`) for each relay domain host after `tunnel-list` in `dns.uc` (regression-tested in `test-backend.sh`), aligning `@relay4`/`@relay_ports` with Mihomo's domestic GTM resolution offline of the tunnel. |
| Active `/etc/hotplug.d/iface/50-arpbind` hook + 5 leftover `bridger` `clsact` qdiscs + Dec-6 orphan PIDs (`22714`, `23263`) | OpenWrt `/sbin/hotplug-call` sources every regular file in `/etc/hotplug.d/iface/*` regardless of `rc.d` or `+x`, and `/etc/init.d/bridger stop` left empty `clsact` shells on `br-lan`, `phy1-ap0`, and `lan2..4`. | Added `remove_files: ["/etc/hotplug.d/iface/50-arpbind"]` + `tc -j qdisc show` `clsact` sweep in `provision.json`/`host.uc`, enforced both in `doctor.uc:host_steering_clean`, and reaped orphan PIDs `22714`/`23263`. |
| 365-day tmpfs & `<80ms` hotpath creep, upgrade manifest & firewall trigger hygiene | `/tmp/prism/dhcp_obs/*.json` and `lan_names.json` never expired old guest MACs; `keep.d/prism` omitted `/etc/config/prism`; `init.d/prism` lacked a `firewall` config-change trigger; `prismd.uc` `kick_timer` handle was unreferenced. | Added 7-day pruning in `identity.uc`, added `/etc/config/prism` to `prism/lib/upgrade/keep.d/prism`, added `firewall` config trigger in `init.d/prism`, and pinned `kick_timer` in `prismd.uc`. |

## Hotfix: `core.event()` `>256 KB` rotation crash loop (v6.1.2, 24 December 2026)

Nine days post-deploy (`uptime=81d 8h`, `MemAvailable=135 MB`, `+57` `TCPMemoryPressures` and `+1,238` `MPTcpExt.RcvPruned` over 9 days), `/tmp/prism/events.log` crossed `256,000` bytes (`256,002 B`) for the first time since `v5.8.1`. Because `ucode -S` (strict mode) does not hoist function declarations, `core.event()` (`lib/core.uc:70`) calling `write_atomic()` (declared at `L223`) threw `Reference error: access to undeclared variable write_atomic`, crashing `prismd` on startup in a 5-second `procd` respawn loop before publishing `ubus` object `prism` (leaving forwarding intact while the Web Console reported `LINK · OFFLINE 0s`):

- **Fix (`lib/core.uc`)**: Moved `write_atomic()` above `event()` (right after `err()`), wrapped file rotation/append inside `try/catch` so log I/O errors can never kill `prismd`, and audited all 22 `.uc` files against live `ucode` built-ins and module exports (confirmed `0` remaining forward calls or missing exports).
- **Regression guard (`tools/test-backend.sh`) & UX polish (`www/prism/js/main.js`)**: Added an end-to-end `>256 KB` `core.event()` rotation test in `test-backend.sh` and omitted the misleading `0s` suffix on `LINK · OFFLINE` when no initial heartbeat succeeded yet.
- **Log-driven DNSPod DoH upstream optimization (`etc/config/prism`, `lib/config.uc`, live UCI)**: Nine-day SmartDNS logs showed `896/904` (`99.1%`) warnings came from `1.12.12.12` (`79.4 ms` RTT, `357–1389 ms` TTFB, `Connection refused` / `HTTP 502`), whereas DNSPod's `120.53.53.53` measured `8.38 ms` RTT (`87–203 ms` TTFB, `0` refused). Replaced `1.12.12.12` with `120.53.53.53` (`doh.pub`), automatically propagating to SmartDNS, Mihomo, and `inet prism` `output` (`cn_doh_ips`).
