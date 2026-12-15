// Wi-Fi keep-alive for the LAN side.
//
//   guard     any AP down or its radio's survey counter frozen -> reload the
//             affected radio (or all radios if multiple fail), after three
//             >=15s strikes and at most once per ten minutes
//   sta_role  the backup client radio runs only while the copper is unplugged
//             (AP + STA on one mt76 radio hangs the firmware)

import * as fs from "fs";
import * as ubus from "ubus";
import { cursor } from "uci";
import * as core from "../lib/core.uc";
import * as facts from "../lib/facts.uc";

const STRIKES = 3;
const MIN_CHECK_GAP = 15;
const RECOVER_GAP = 600;
const SURVEY_FLOOR = 20000;

// True when the AP is up and forwarding inside the LAN bridge.
export function ap_forwarding(dev) {
	let sys = "/sys/class/net/" + dev;
	return core.read(sys + "/brport/state") == "3" && core.read(sys + "/operstate") == "up";
};

export function resolve_radio(dev, wstatus) {
	for (let rname, rinfo in (wstatus ?? {})) {
		for (let iface in (rinfo?.interfaces ?? []))
			if (iface?.ifname == dev)
				return rname;
	}
	let m = match(dev ?? "", /^phy([0-9]+)/);
	return m ? ("radio" + m[1]) : null;
};

function wireless_status() {
	let bus = ubus.connect();
	let res = bus?.call("network.wireless", "status");
	bus?.disconnect();
	return type(res) == "object" ? res : {};
}

// "channel active time" of the channel in use. A value that stops moving
// means the radio firmware has hung even though the interface looks up.
function active_time(dev) {
	let in_use = false;
	for (let line in split(core.sh("iw dev " + core.shq(dev) + " survey dump").out, "\n")) {
		if (index(line, "[in use]") >= 0)
			in_use = true;
		let m = in_use ? match(line, /channel active time:\s+([0-9]+)/) : null;
		if (m)
			return int(m[1]);
	}
	return null;
}

// Pure per-AP health & survey-freeze state machine (exported for deterministic tests).
export function eval_guard(aps, st, now, probe_fn, wstatus_fn) {
	if (!length(aps ?? []))
		return null;
	st.active ??= {};
	st.dev_strikes ??= {};
	st.checked ??= 0;
	st.recovered ??= 0;
	if (st.checked && now >= st.checked && (now - st.checked) < MIN_CHECK_GAP)
		return null;
	st.checked = now;

	let hit_devs = [], hit_reasons = [];
	for (let dev in aps) {
		let sample = probe_fn(dev);
		let up = !!sample?.up, t = sample?.active;
		let prev = st.active[dev];
		let frozen = false;
		if (t != null) {
			if (prev != null && t == prev && t > SURVEY_FLOOR)
				frozen = true;
			st.active[dev] = t;
		}
		let bad = !up ? "ap_down" : (frozen ? "survey_frozen" : null);
		if (bad) {
			st.dev_strikes[dev] = (st.dev_strikes[dev] ?? 0) + 1;
			if (st.dev_strikes[dev] >= STRIKES) {
				push(hit_devs, dev);
				push(hit_reasons, dev + ":" + bad);
			}
		}
		else {
			st.dev_strikes[dev] = 0;
		}
	}
	for (let k in keys(st.dev_strikes))
		if (!(k in aps))
			delete st.dev_strikes[k];
	st.strikes = 0;
	for (let dev in aps)
		if ((st.dev_strikes[dev] ?? 0) > st.strikes)
			st.strikes = st.dev_strikes[dev];

	if (!length(hit_devs) || (st.recovered && now >= st.recovered && (now - st.recovered) < RECOVER_GAP))
		return null;

	for (let dev in hit_devs) {
		st.dev_strikes[dev] = 0;
		delete st.active[dev];
	}
	st.strikes = 0;
	st.recovered = now;

	let wstat = wstatus_fn ? wstatus_fn() : {};
	let radios = [], unknown = false;
	for (let dev in hit_devs) {
		let r = resolve_radio(dev, wstat);
		if (!r)
			unknown = true;
		else if (!(r in radios))
			push(radios, r);
	}
	let single_radio = (!unknown && length(radios) == 1 && length(hit_devs) < length(aps)) ? radios[0] : null;
	return {
		devs: hit_devs,
		reason: join(",", hit_reasons),
		radio: single_radio,
		cmd: single_radio ? ("wifi reload " + core.shq(single_radio)) : "wifi reload",
	};
};

function guard(ctx) {
	let cfg = ctx.cfg.wifi, st = (ctx.st.wifi ??= { strikes: 0, recovered: 0, checked: 0, active: {}, dev_strikes: {} });
	if (!cfg.guard || !length(cfg.ap))
		return;
	let act = eval_guard(cfg.ap, st, ctx.now,
		(dev) => ({ up: ap_forwarding(dev), active: active_time(dev) }),
		wireless_status);
	if (!act)
		return;
	core.event("WIFI recover %s (%s)", act.reason, act.radio ?? "all");
	core.act(act.cmd);
}

function sta_role(ctx) {
	let section = ctx.cfg.wifi.backup_sta, uplink = ctx.cfg.shaper.device;
	let uci = cursor();
	if (!length(section) || uci.get("wireless", section) == null)
		return;
	let want = facts.carrier(uplink) ? "1" : "0";
	if ((uci.get("wireless", section, "disabled") ?? "0") == want)
		return;
	core.event("WIFI backup sta %s (copper %s)", want == "1" ? "off" : "on", want == "1" ? "up" : "down");
	if (core.is_dry())
		return;
	uci.set("wireless", section, "disabled", want);
	uci.commit("wireless");
	let radio = uci.get("wireless", section, "device") ?? "";
	core.act(length(radio) ? ("wifi reload " + core.shq(radio)) : "wifi reload");
}

export function apply(ctx) {
	sta_role(ctx);
	// The first minutes after boot the APs are still settling; a reload then
	// only makes it worse.
	if (ctx.facts.uptime >= ctx.cfg.main.boot_grace)
		guard(ctx);
};
