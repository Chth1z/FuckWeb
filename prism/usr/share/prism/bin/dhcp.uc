// dnsmasq serializes its lease callbacks. Record each event, fast-admit
// already-enrolled devices into @verified_pairs without waiting for a full
// reconcile pass, and then schedule async reconcile for full bookkeeping.
import * as ubus from "ubus";
import { record_dhcp, fast_admit } from "../mod/identity.uc";

let ev = {
	action: getenv("ACTION"), mac: getenv("MACADDR"), ip: getenv("IPADDR"),
	host: getenv("DNSMASQ_SUPPLIED_HOSTNAME") || getenv("HOSTNAME"),
	opt55: getenv("DNSMASQ_REQUESTED_OPTIONS"), vendor: getenv("DNSMASQ_VENDOR_CLASS"),
	cid: getenv("DNSMASQ_CLIENT_ID"), iface: getenv("DNSMASQ_INTERFACE"),
};
if (record_dhcp(ev)) {
	try { fast_admit(ev); } catch (e) {}
	let bus = ubus.connect();
	bus?.call("prism", "reconcile", {});
	bus?.disconnect();
}
