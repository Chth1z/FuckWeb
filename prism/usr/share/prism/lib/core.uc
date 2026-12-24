// Shared primitives: paths, shell, files, logging, persistent state.
// Nothing in here knows about strands, tunnels or DNS.

import * as fs from "fs";
import * as ulog from "log";
import { md5 } from "digest";

export const VERSION = "6.1.2";
export const SHARE = fs.dirname(sourcepath(0, true));
export const RUN = getenv("PRISM_RUN") ?? "/tmp/prism";
export const ETC = getenv("PRISM_ETC") ?? "/etc/prism";
export const STATE_DIR = ETC + "/state";
export const UCI_DIR = getenv("PRISM_UCI");

let dry = false;
let verbose = false;

ulog.ulog_open(ulog.ULOG_SYSLOG, ulog.LOG_DAEMON, "prism");

export function set_mode(opt) {
	dry = !!opt.dry;
	verbose = !!opt.verbose;
};

export function is_dry() {
	return dry;
};

export function now() {
	return time();
};

export function uptime() {
	return int(split(fs.readfile("/proc/uptime") ?? "0", " ")[0]);
};

export function digest(s) {
	return md5(s);
};

// --- logging ---------------------------------------------------------------

export function info(fmt, ...args) {
	let msg = sprintf(fmt, ...args);
	if (verbose || dry)
		warn(msg, "\n");
	else
		ulog.ulog(ulog.LOG_INFO, "%s", msg);
};

export function err(fmt, ...args) {
	let msg = sprintf(fmt, ...args);
	warn("prism: ", msg, "\n");
	if (!dry)
		ulog.ulog(ulog.LOG_ERR, "%s", msg);
};

export function write_atomic(path, data, mode) {
	let c = clock(true);
	let tmp = sprintf("%s.tmp.%d.%d", path, c[0], c[1]);
	if (fs.writefile(tmp, data) !== length(data)) {
		err("incomplete write to %s", tmp);
		fs.unlink(tmp);
		return false;
	}
	if (mode != null && !fs.chmod(tmp, mode)) {
		fs.unlink(tmp);
		return false;
	}
	if (fs.rename(tmp, path) != true) {
		fs.unlink(tmp);
		return false;
	}
	return true;
};

// A state transition worth keeping. A pass that changes nothing logs nothing.
export function event(fmt, ...args) {
	let msg = sprintf(fmt, ...args);
	if (dry) {
		warn("event: ", msg, "\n");
		return;
	}
	ulog.ulog(ulog.LOG_NOTICE, "%s", msg);
	try {
		let path = RUN + "/events.log";
		let st = fs.stat(path);
		if (st && st.size > 256000) {
			let keep = filter(split(fs.readfile(path) ?? "", "\n"), (l) => length(l));
			write_atomic(path, join("\n", slice(keep, int(length(keep) / 2))) + "\n");
		}
		let f = fs.open(path, "a");
		if (f) {
			f.write(sprintf("%d %s\n", time(), msg));
			f.close();
		}
	}
	catch (e) {
		err("event log: %s", e.message ?? e);
	}
};

function parse_event_line(line) {
	let m = match(line, /^([0-9]+) (.*)$/);
	if (!m)
		return null;
	let msg = m[2];
	let sp = index(msg, " ");
	let tag = sp > 0 ? lc(substr(msg, 0, sp)) : lc(msg);
	let body = sp > 0 ? substr(msg, sp + 1) : msg;
	return { ts: int(m[1]), tag, body, msg };
}

export function read_events(limit, tag_filter) {
	let raw = fs.readfile(RUN + "/events.log");
	if (!raw)
		return [];
	let lines = split(trim(raw), "\n");
	let want = length(tag_filter ?? "") ? lc(tag_filter) : "";
	let lim = int(limit ?? 60) || 60;
	let out = [];
	for (let i = length(lines) - 1; i >= 0 && length(out) < lim; i--) {
		let ev = parse_event_line(lines[i]);
		if (!ev)
			continue;
		if (length(want) && ev.tag != want)
			continue;
		push(out, { ts: ev.ts, msg: ev.msg });
	}
	return out;
};

export function events_summary(window_sec) {
	let now_ts = time();
	let win = int(window_sec ?? 86400) || 86400;
	let cut_1h = now_ts - 3600, cut_24h = now_ts - 86400, cut_win = now_ts - win;
	let raw = fs.readfile(RUN + "/events.log");
	let by = {}, total = 0, count_1h = 0, count_24h = 0, count_window = 0;
	let oldest_ts = 0, newest_ts = 0;
	if (raw) {
		for (let line in split(raw, "\n")) {
			if (!length(line))
				continue;
			let ev = parse_event_line(line);
			if (!ev)
				continue;
			total++;
			if (!oldest_ts || ev.ts < oldest_ts)
				oldest_ts = ev.ts;
			if (ev.ts > newest_ts)
				newest_ts = ev.ts;
			let in1h = ev.ts >= cut_1h;
			let in24h = ev.ts >= cut_24h;
			let inwin = ev.ts >= cut_win;
			if (in1h)
				count_1h++;
			if (in24h)
				count_24h++;
			if (inwin)
				count_window++;
			let rec = (by[ev.tag] ??= { tag: ev.tag, c1h: 0, c24h: 0, cwin: 0, total: 0, last_ts: 0, last_msg: "" });
			rec.total++;
			if (in1h)
				rec.c1h++;
			if (in24h)
				rec.c24h++;
			if (inwin)
				rec.cwin++;
			if (ev.ts >= rec.last_ts) {
				rec.last_ts = ev.ts;
				rec.last_msg = ev.body;
			}
		}
	}
	let by_tag = values(by);
	sort(by_tag, (a, b) => (b.cwin - a.cwin) || (b.c24h - a.c24h) || (b.total - a.total) || (a.tag < b.tag ? -1 : 1));
	return { now: now_ts, window_sec: win, total, count_1h, count_24h, count_window, oldest_ts, newest_ts, by_tag };
};

// --- shell -----------------------------------------------------------------

export function shq(s) {
	return "'" + replace("" + s, /'/g, "'\\''") + "'";
};

// Run a command that only reads. Returns { code, out }.
export function sh(cmd) {
	let p = fs.popen("{ " + cmd + "\n} 2>&1", "r");
	if (!p)
		return { code: -1, out: "" };
	let chunks = [];
	for (;;) {
		let chunk = p.read(8192);
		if (chunk == null) {
			let error = fs.error();
			if (error == "Interrupted system call")
				continue;
			p.close();
			return { code: -1, out: error };
		}
		if (!length(chunk))
			break;
		push(chunks, chunk);
	}
	let code = p.close();
	return { code: code ?? -1, out: join("", chunks) };
};

export function ok(cmd) {
	return system("{ " + cmd + "\n} >/dev/null 2>&1") == 0;
};

// Run a command that changes the system. Dry runs print it instead.
export function act(cmd) {
	if (dry) {
		warn("would run: ", cmd, "\n");
		return true;
	}
	let r = sh(cmd);
	if (r.code != 0)
		err("command failed (%d): %s: %s", r.code, cmd, trim(r.out));
	return r.code == 0;
};

export function pidof(name) {
	return ok("pidof " + shq(name));
};

// --- files -----------------------------------------------------------------

export function read(path) {
	let s = fs.readfile(path);
	return s == null ? null : trim(s);
};

// Non-empty, non-comment lines of a list file.
export function lines(path) {
	let out = [];
	for (let line in split(fs.readfile(path) ?? "", "\n")) {
		line = trim(replace(line, /#.*$/, ""));
		if (length(line))
			push(out, line);
	}
	return out;
};

export function utf8_trunc(s, max_bytes) {
	if (length(s ?? "") <= max_bytes)
		return s ?? "";
	let n = max_bytes;
	while (n > 0 && (ord(s, n) & 0xC0) == 0x80)
		n--;
	return substr(s, 0, n);
};

// Returns true when the file content changed.
export function write_if_changed(path, data, mode) {
	if (fs.readfile(path) == data)
		return false;
	assert(write_atomic(path, data, mode), "cannot replace " + path);
	return true;
};

// Kernel knobs under /proc and /sys. Writes only when the value differs.
export function knob(path, value) {
	let cur = read(path);
	if (cur == null || cur == "" + value)
		return false;
	if (dry) {
		warn("would set ", path, " = ", value, "\n");
		return true;
	}
	fs.writefile(path, "" + value);
	return true;
};

// Dry runs render into RUN/plan so a live instance never reads a draft.
export function outpath(name) {
	if (!dry)
		return RUN + "/" + name;
	fs.mkdir(RUN + "/plan");
	return RUN + "/plan/" + name;
};

export function load_json(path, fallback) {
	let s = fs.readfile(path);
	if (!s)
		return fallback;
	try {
		return json(s) ?? fallback;
	}
	catch (e) {
		err("bad json in %s: %s", path, e.message);
		return fallback;
	}
};

export function save_json(path, value, mode) {
	return write_atomic(path, sprintf("%.1J\n", value), mode);
};

// One reconciler at a time. Returns the handle (keep it referenced) or null.
export function lock(name) {
	let f = fs.open(RUN + "/" + name + ".lock", "w");
	if (!f)
		return null;
	if (f.lock("xn"))
		return f;
	f.close();
	return null;
};

export function init_dirs() {
	fs.mkdir(RUN);
	if (!dry)
		fs.mkdir(STATE_DIR);
};

export function with_lock(name, wait_s, fn) {
	init_dirs();
	let h = lock(name);
	for (let i = 0; !h && i < (wait_s ?? 0) * 10; i++) {
		sleep(100);
		h = lock(name);
	}
	assert(h, "timed out waiting for " + name + " lock");
	try {
		let res = fn();
		h.close();
		return res;
	}
	catch (e) {
		h.close();
		die(e);
	}
};
