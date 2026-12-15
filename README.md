# Prism 6.1.1

*one beam, twenty-one wavelengths.*

運行於 Redmi AX6000（ImmortalWrt 25.12 / Linux 6.12 aarch64）上的多鏈路雙向令牌桶編織、設備隔離與零洩漏分流系統。針對上游網路按單一 L3 身份（MAC + DHCP IP）實施令牌桶限速（`CIR ≈ 10 Mbps`, `Bc = 1.0 MB`）且受限於 `100 Mbps` 實體銅線埠的場景，Prism 將業務流分散編織至 21 條上聯光譜通道（`wan` + `vwan1..vwan20`）：**電競與實時流使用物理隔離的 VIP 專線，常規直連/代理連線動態收割各健康線路突發與剩餘頻寬，Mode A `MAC . IP` 雙因子與每設備獨立 TProxy 埠確保跨設備與境外流量嚴格防洩漏，自建 `JP-Lightsail-VLESS` 節點透過最多 6 端點 / 5 附加子流 MPTCP 突破單線 10 Mbps 限制。**

- **系統架構總覽**：[ARCHITECTURE.md](ARCHITECTURE.md) · **細部設計與不變量**：[prism/etc/prism/ARCHITECTURE.md](prism/etc/prism/ARCHITECTURE.md)
- **前端 HTTP / ubus API 規範**：[API.md](API.md)
- **工程與線上驗證報告**：[ENGINEERING_REPORT.md](ENGINEERING_REPORT.md)
- **歷史設計規格（歸檔參考）**：[DEVICE_ROUTING_DESIGN.md](DEVICE_ROUTING_DESIGN.md) · [DESIGN.md](DESIGN.md)
- **控制台面板**：<http://192.168.16.1/prism/>（局域網內只讀狀態免登錄；修改配置或檢視連線流表須使用路由器帳號登錄）

---

## 一、 系統分流與雙平面編織架構

```mermaid
flowchart TB
    subgraph ClientLayer["LAN 與 Wi-Fi 6 接入層 (MT7915 AQL 低延遲調優)"]
        LAN["💻 終端設備 (無需開啟用戶端代理，由路由器全權接管與隔離)"]
    end

    subgraph ClassifyLayer["內核 nftables classify 智能分流與門禁層"]
        Admit["1. Mode A 雙因子門禁 & 封鎖<br/>(@dev_block 或 ether . ip != @verified_pairs -> drop)"]
        RelayPort["2. 中繼許可埠放行 (@relay_ports -> direct_ok)<br/>QUIC UDP/443 拒止 (icmpx admin-prohibited)"]
        SplitCheck["3. 設備與名單分流（優先級由上而下）<br/>@dev_direct -> direct_ok | @dev_tunnel / 同IP其餘埠 / @tunnel4 / @tunnel4_dns -> divert<br/>@domestic4 / @domestic4_dns -> direct_ok | 其餘海外流量 -> divert"]
    end

    subgraph ProxyLayer["Mihomo 獨立設備隔離埠 & 手動中繼 (TW-HOME / MPTCP)"]
        DevPort["每設備專屬 TProxy 監聽 (IN-NAME -> select 策略組，禁放 DIRECT/REJECT)<br/>預設回退手動 TW-HOME 組；選擇持久化於 /etc/prism/state/device_relays.json"]
        MPTCP["JP-Lightsail-VLESS 開啟 mptcp: true<br/>內核選取最多 6 個健康端點 / 5 條附加 MP_JOIN 子流並行聚合"]
    end

    subgraph WeaveLayer["21 鏈路雙平面編織層 (VIP + Burst-Harvest)"]
        VIPLane["⚡ VIP 遊戲專線 (@vip_lane)<br/>依 TTFB、失敗率與負載選出並維持黏滯遲滯，主動避讓 MPTCP 端點"]
        HarvestPool["🌾 Burst-Harvest 收割池 (@pattern，最多 252 槽)<br/>1s 單次封包出站計帳，上下行各自對 CIR 積分後取 min(down, up) 估算突發額度<br/>依剩餘頻寬 × (1 + credit) × loss_quality 分配新流權重"]
    end

    subgraph QoSLayer["雙向 HTB + fq_codel 分級佇列"]
        QoS["wan 上行 95% / br-lan 下行 90% HTB (burst ≈ 4ms)<br/>三類 fq_codel（2/5/5 ms target），單向總佇列記憶體上限 10 MiB"]
    end

    LAN --> Admit --> RelayPort --> SplitCheck
    SplitCheck -->|"海外與代理流量"| ProxyLayer -->|"weave_out (per-connection)"| HarvestPool
    SplitCheck -->|"直連遊戲/實時/國內流量"| VIPLane & HarvestPool
    VIPLane --> QoS
    HarvestPool --> QoS
```

---

## 二、 現行架構重點（6.1.1 長期維護版）

1. **單次封包計帳、時延感知零槽避障 Burst-Harvest 與單調時鐘 VIP 專線（[weave.uc](prism/usr/share/prism/mod/weave.uc) & [prism.nft.ut](prism/usr/share/prism/tpl/prism.nft.ut)）**
   - `postrouting` 在單一規則 `oifname @strands_up jump acct_wan_up` 累加出站計數；每條線路上下行獨立依 `clamp(tokens + (CIR - rate) * dt, 0, 1MB)` 積分，結合相對丟包基線 `rel_loss`、`max(rate, now * 0.75)` 快速突發感知與阻尼相對時延因子 `ttfb_q`（日間低時延均勻散佈、晚高峰自動避讓高延遲慢速線路）分配 `@pattern` 權重；當令牌耗盡且接近限速膝點（`tokens <= 12%` 且負載 `>= 85% CIR`）時直接賦予 **0 槽位**，徹底屏蔽尾丟包線路。
   - `@vip_lane` 綜合 TTFB、相對丟包、令牌赤字與衰減峰值評分，由 `prismd` 以單調時鐘維護 180 秒最小駐留與連續 3 秒重載逃生門檻（`reconcile` 保留仍健康有效的現有 VIP）；通用小包 UDP 准入收緊至 `<= 400B` 並經 `@udp_vip_meter`（`12/min burst 6`）防洪，且僅對 `ct bytes >= 8MB && meta length > 800` 的大包流清除 `0x100` 優先位，使長時電競/語音小包流全程留在 `1:10` 不降階。
2. **全鏈路零洩漏、零閃存磨損與 `<80ms` Mode A 極速重連（[kernel.uc](prism/usr/share/prism/mod/kernel.uc)、[guard.uc](prism/usr/share/prism/mod/guard.uc)、[identity.uc](prism/usr/share/prism/mod/identity.uc)、[dns.uc](prism/usr/share/prism/mod/dns.uc)）**
   - 強制 `fail_open = 0`、`remainder = "tunnel"`、`fullcone = 0`（嚴格狀態化對稱/端口受限 Masquerade，封堵共享上游 L2 網段的入站 UDP 穿透）與無條件 `speed-check-mode none`（徹底杜絕 SmartDNS 針對解析結果直發未標記境外 TCP/ICMP 探針）；WAN 區僅保留 `Allow-DHCP-Renew`（停用 `Allow-Ping`、IPv6 與 IPSec/ISAKMP 暴露規則，21 條 `vwan*` 在上游二層完全隱身）。國內解析與代理中繼入口域名（`nameserver /<relay_host>/cn`，對齊 Mihomo `proxy-server-nameserver` 國內 GTM 並脫離隧道冷啟動依賴）採用阿里雲 + DNSPod 雙廠商 DoH `fastest-response` 並經 `output -> weave_out` 多線編織；國內 ICMP 經 `direct_ok`（`0x20000000`）放行而境外 ICMP 在 `divert` 嚴格丟棄；`100.64.0.0/10` 納入正式分流；`policy == "block"` 終端暫停 Mihomo TProxy 監聽埠並保留節點選擇記憶。
   - `guard.uc` 以內聯候選腳本校驗 `nft -c`，僅在核心原子交易成功後於 `guard.commit()` 更新閃存 `/etc/prism/guard.nft`，並自動偵測自癒被清空的核心 `prism_guard verified_pairs` 集合。
   - DHCP 熱插拔經 [50-prism](prism/etc/hotplug.d/dhcp/50-prism) → [dhcp.uc](prism/usr/share/prism/bin/dhcp.uc) 對已建檔非封鎖終端立即執行 `identity.fast_admit()`（`<80ms` 原子同步 `prism` 與 `prism_guard` `@verified_pairs`），配合 `kernel.apply()` 內 `identity` 鎖、`fresh_pairs()` 與 7 天過期未建檔 `dhcp_obs`/`lan_names` 自動回收，消除跨進程 TOCTOU 窗口與長時 tmpfs 堆積。
3. **端到端 QoS → Wi-Fi 6 WMM/AQL 整機融合、百兆 GSO 防阻塞與原生控制台（[99-prism.conf](prism/etc/sysctl.d/99-prism.conf)、[host.uc](prism/usr/share/prism/mod/host.uc)、[provision.json](prism/etc/prism/provision.json)、[www/prism](prism/www/prism/)）**
   - `postrouting` `1:10` TCP 控制幀嚴格收斂至 `SYN|FIN|RST <= 128B`（根除同流 TCP 亂序），豁免 `@relay_ports` UDP 隧道的 `64MB -> 1:30` 降階，並在 `acct_lan_down` 將下行優先級精準映射至 `hostapd` RFC 8325 `qos_map_set`（`1:10 <=512B -> EF / AC_VO`、`1:10 >512B -> CS4 / AC_VI`、`1:30 -> LE 0x01 / AC_BK`，不污染 WAN 出站 DSCP）；雙向對稱鉗制 `SYN` / `SYN+ACK` MSS（`1440`），並在百兆鏈路上將 `wan`/`vwan*` `gso_max_size` 鉗制至 `4500B`（串行化延遲由 `5.24ms` 降至 `0.36ms`）、`eth0`/`wan` GRO 與 `br-lan` GSO 鉗制至 `9000B`。
   - 針對 488 MB 無 Swap 與無硬體 RTC 整機宣告式收斂：停用與 RPS/HTB 衝突的 `packet_steering`、`bridger`（同步清除殘留 `clsact` 佇列）、`autoreboot` 與開機 `arpbind`（並移除 `/etc/hotplug.d/iface/50-arpbind` 熱插拔鉤子），配置純 IPv4 備援 NTP（`203.107.6.88`、`use_dhcp=0`）及每 7 天一次的 `/etc/prism/state/clock.anchor` 斷電冷啟動時鐘錨點（杜絕長時零寫盤後斷電導致 Portal/DoH TLS 證書未生效死鎖），並實現按射頻獨立的 Wi-Fi 6 韌體假死（`survey_frozen`）與單頻掉線自癒；關閉 `/tmp` 核心轉儲炸彈（`core_pattern=|/bin/false`、`suid_dumpable=0`），顯式設定 `tcp_mem = 40/56/80 MiB`、`tcp_rmem/wmem` 上限 `3/2 MiB`、`tcp_slow_start_after_idle = 0`、`tcp_notsent_lowat = 32768`；啟用單跳 CPU1–3 RPS、`eth0` 16 佇列按核 XPS 及冪等 Wi-Fi 6 AQL（`aql_threshold = 6000 us`、`VO/VI 1500/4000`、`BE/BK 2500/6000`）。
   - 原生 ES6 控制台支援折射頁 `TW-HOME` 與每設備內聯節點切換、離線檔案兩段式遺忘、多 MAC/多 IP 流表過濾、單波長鎖定上下行雙軌示波器，以及藍圖頁 46 項實時不變量巡檢。

---

## 三、 目錄結構

```text
README.md                    專案入口與維護操作手冊
ARCHITECTURE.md              根目錄架構索引
API.md                       Prism 6.1 前端 HTTP / ubus API 規範（與 rpcd ACL 對應）
ENGINEERING_REPORT.md        工程診斷實測、改動摘要與線上部署驗證記錄
DESIGN.md                    5.0 原始實體測試與數學基線（歸檔參考）
DEVICE_ROUTING_DESIGN.md     多設備隔離與認證設計規格（階段性歸檔參考）
prism/                       路由器根目錄鏡像（/etc、/lib、/usr、/www）
tools/                       本地演練（rehearse.sh）、後端與隱私測試、版本檢查與部署腳本
legacy/                      早期 v1（shell）與 v2（hotel-suite）歸檔快照
```

---

## 四、 維護模式驗證與部署指令

### 1. 本機與路由器非破壞性驗證（改動後必跑）

```bash
git diff --check
./tools/version.sh --check
find prism/www/prism/js -name '*.js' -print0 | xargs -0 -n1 node --check
for f in tools/*.sh; do bash -n "$f"; done

./tools/rehearse.sh plan --full          # 將本地樹同步至 /tmp/prism-rehearsal 演練並校驗，不更動線上狀態
./tools/rsh 'sh -s' < tools/test-backend.sh
./tools/rsh 'sh -s' < tools/test-privacy-netns.sh
```

### 2. 部署與線上健康核對

```bash
./tools/deploy.sh                        # 同步代碼/清單/前端，自動校驗版本與 LF，不通過則回滾
./tools/deploy.sh --config               # 連同 /etc/config/prism 一起推送（慎用，會覆蓋面板修改）
./tools/deploy.sh --assets               # 連同 mihomo.gz / 域名表 / zashboard 靜態資源一起推送
./tools/deploy.sh --secrets              # 連同 relays.json 一起推送

./tools/rsh prism strands                # 檢查 21 條線路健康、TTFB、Burst 額度與槽位
./tools/rsh prism doctor                 # 檢查全項關鍵不變量與守護表（非 0 代表存在 fail）
./tools/rsh prism report                 # 檢視路由器資源、1H/24H 網路滾動指標與事件統計
./tools/rsh "prism events --summary"     # 依事件類別檢視近 1h / 24h / 累計狀態躍遷次數
./tools/rsh "ubus call prism status"     # 檢查運行中版本、健康數、MPTCP 子流數
./tools/rsh "logread -l 30"              # 確認無 ucode -S / OOM / nft 錯誤
```

---

## 五、 常用維護調整位置速查

| 調整項 | 文件路徑 |
|---|---|
| 全局參數與可調範圍白名單 | `prism/etc/config/prism`、`prism/usr/share/prism/lib/config.uc`（`SCHEMA` / `TUNABLE`） |
| 國內白名單段 / 強制隧道段 / 強制隧道域名 | `prism/etc/prism/lists/`（`domestic4.list`、`tunnel4.list`、`tunnel-domains.list`） |
| 代理中繼節點配置 | `prism/etc/prism/relays.json`（不入 Git 庫，需 `--secrets` 推送） |
| 令牌桶參數與 `Burst-Harvest` 權重 | `prism/usr/share/prism/mod/weave.uc` |
| 內核 `nftables` 骨架與防護規則 | `prism/usr/share/prism/tpl/prism.nft.ut`、`prism/usr/share/prism/mod/kernel.uc`、`prism/usr/share/prism/mod/guard.uc` |
| 設備指紋認證與 Mode A 准入 | `prism/usr/share/prism/mod/identity.uc`、`prism/usr/share/prism/bin/dhcp.uc` |
| Portal 認證插件 | `prism/usr/share/prism/portal/linkbroad.uc` |
| 前端 `ubus` API 與權限清單 | `prism/usr/share/prism/mod/api.uc`、`prism/usr/share/rpcd/acl.d/prism.json`（規範見 [API.md](API.md)） |
| 前端模組化控制台 | `prism/www/prism/`（`index.html`、`css/`、`js/` 原生 ES6 Modules） |
| 若更新版號需同步前/後端 | `./tools/version.sh <新版本>`（修改完用 `./tools/version.sh --check` 確認一致性） |
