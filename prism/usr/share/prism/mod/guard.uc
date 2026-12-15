// Independent forwarding guard. fw4 loads its persistent rules before Prism
// starts; kernel.teardown removes only inet prism, never inet prism_guard.
import * as fs from "fs";
import * as core from "../lib/core.uc";
import { path } from "../lib/config.uc";

export function relay_ports(cfg, ctx) {
	let relays = [];
	let is_ip4 = (s) => match(s ?? "", /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/);
	let by_host = ctx?.tunnel?.relay_host_ips ?? {};
	for (let n in ctx.tunnel.transports ?? []) {
		let port = int(n.port ?? n.server_port ?? 443);
		if (!(port > 0 && port <= 65535)) continue;
		// Fixed proxy transports only; arbitrary destination ports stay closed.
		let protos = n.type in [ "hysteria", "hysteria2", "tuic" ] ? [ "udp" ] :
			(n.type in [ "shadowsocks", "ss" ] ? [ "tcp", "udp" ] : [ "tcp" ]);
		let host_ips = filter(by_host[n.server] ?? [], is_ip4);
		let servers = is_ip4(n.server) ? [ n.server ] : host_ips;
		for (let srv in servers)
			for (let proto in protos)
				push(relays, sprintf("%s . %s . %d", srv, proto, port));
	}
	for (let ip in cfg.tunnel.guard_ssh4)
		if (match(ip, /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/)) push(relays, ip + " . tcp . 22");
	return sort(uniq(relays));
};

export function render_rules(cfg, ctx, include_pairs) {
	let rows = [ "table inet prism_guard", "delete table inet prism_guard", "table inet prism_guard {" ];
	let set = (name, kind, items) => {
		push(rows, "set " + name + " { type " + kind + ";");
		if (length(items)) push(rows, "elements = { " + join(", ", uniq(items)) + " }");
		push(rows, "}");
	};
	let idp = ctx.identity;
	set("lan", "ifname", map(cfg.main.lan_dev, (d) => sprintf('"%s"', d)));
	set("direct_devices", "ether_addr", idp.sets.direct);
	set("blocked_devices", "ether_addr", idp.sets.block);
	set("verified_pairs", "ether_addr . ipv4_addr", include_pairs ? idp.pairs : []);

	set("relay_ports", "ipv4_addr . inet_proto . inet_service", ctx.relay_ports);
	push(rows,
		"chain dns { type nat hook prerouting priority -101; policy accept;",
		"iifname @lan meta l4proto { tcp, udp } th dport 53 counter redirect to :53", "}",
		"chain dns_input { type filter hook input priority -5; policy accept;",
		"iifname @lan meta l4proto { tcp, udp } th dport 853 counter reject with icmpx type admin-prohibited", "}",
		"chain forward { type filter hook forward priority -5; policy accept;",
		"iifname != @lan return", "oifname @lan return",
		"ether saddr @blocked_devices counter drop",
		"meta nfproto ipv6 counter drop",
		"ether saddr . ip saddr != @verified_pairs counter drop",
		"meta l4proto { tcp, udp } th dport { 53, 853 } counter reject with icmpx type admin-prohibited",
		"ether saddr @direct_devices return",
		"ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } return",
		"ip daddr . meta l4proto . th dport @relay_ports counter return",
		"meta mark & 0x20000000 == 0x20000000 counter return",
		"counter drop comment \"blocked-fallback\"", "}", "}");
	if (!include_pairs)
		push(rows, sprintf('include "%s/guard-pairs[.]nft"', core.RUN));
	return join("\n", rows) + "\n";
};

export function render_pairs(ctx) {
	let pairs = uniq(ctx.identity?.pairs ?? []);
	let s = "flush set inet prism_guard verified_pairs\n";
	if (length(pairs))
		s += "add element inet prism_guard verified_pairs { " + join(", ", pairs) + " }\n";
	return s;
};

function live_pairs_ok(want) {
	let r = core.sh("nft list set inet prism_guard verified_pairs");
	if (r.code != 0)
		return false;
	if (!length(want))
		return index(r.out, "elements = {") < 0;
	for (let p in want)
		if (index(r.out, p) < 0)
			return false;
	return true;
}

// Keep static policy on flash (rewritten only when rules/relays/policies change)
// and runtime verified_pairs in tmpfs to avoid UBIFS wear during DHCP/Wi-Fi churn.
export function plan(ctx) {
	let persistent = path("guard.nft");
	if (core.is_dry()) {
		let text = render_rules(ctx.cfg, ctx, true);
		assert(core.write_atomic(core.outpath("guard.nft"), text), "cannot write guard plan");
		return { nft: text };
	}
	let pairs = uniq(ctx.identity?.pairs ?? []);
	let static_text = render_rules(ctx.cfg, ctx, false);
	let static_inline = replace(static_text, /\ninclude "[^"]+"\n$/, "\n");
	let pairs_text = render_pairs(ctx);
	let guard_alive = core.ok("nft list chain inet prism_guard forward");
	let need_static = !guard_alive || fs.readfile(persistent) != static_text || fs.readfile(core.RUN + "/guard.nft") != static_text;
	let need_pairs = need_static || fs.readfile(core.RUN + "/guard-pairs.nft") != pairs_text || !live_pairs_ok(pairs);
	if (!need_static && !need_pairs)
		return null;
	if (need_static) {
		let draft = core.RUN + "/guard.candidate";
		assert(core.write_atomic(draft, static_inline + pairs_text), "cannot stage guard");
		let chk = core.sh("nft -c -f " + core.shq(draft));
		fs.unlink(draft);
		assert(chk.code == 0, "invalid guard: " + trim(chk.out));
	}
	let nft = (need_static ? static_inline : "") + (need_pairs ? pairs_text : "");
	return {
		nft,
		persistent,
		static_text: need_static ? static_text : null,
		pairs_text: need_pairs ? pairs_text : null,
	};
};

export function commit(plan_res) {
	if (!plan_res)
		return;
	if (plan_res.pairs_text)
		assert(core.write_atomic(core.RUN + "/guard-pairs.nft", plan_res.pairs_text, 0o600), "cannot record applied guard pairs");
	if (plan_res.static_text) {
		if (plan_res.persistent && fs.readfile(plan_res.persistent) != plan_res.static_text)
			assert(core.write_atomic(plan_res.persistent, plan_res.static_text, 0o600), "cannot persist guard");
		assert(core.write_atomic(core.RUN + "/guard.nft", plan_res.static_text, 0o600), "cannot record applied guard");
		core.event("GUARD updated (fail_open=0)");
	}
};
