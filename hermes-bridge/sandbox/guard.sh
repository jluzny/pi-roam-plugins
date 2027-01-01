# Safety guard: did the run disturb a real Pi Roam server or Hermes process? Records PID, start time and comm for
# processes and listening ports (owner PID/comm from ss -ltnp), never process arguments. Two modes:
#   guard.sh snapshot <file>
#   guard.sh compare <before> <after>
set -u
mode="${1:-}"
if [ "$mode" = "snapshot" ]; then
	out="${2:?snapshot needs an output file}"
	exec /usr/bin/python3 - "$out" <<'PY'
import os, re, subprocess, sys

out = sys.argv[1]

def proc_info(pid):
    try:
        comm = open(f"/proc/{pid}/comm", "r", encoding="utf-8", errors="replace").read().strip()
        raw = open(f"/proc/{pid}/cmdline", "rb").read()
        stat = open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="replace").read().split()
    except Exception:
        return None
    toks = [t.decode("utf-8", "replace") for t in raw.split(b"\0") if t]
    return comm, stat[21] if len(stat) > 21 else "?", toks

def is_pi_roam_server(comm, toks):
    if not (comm.startswith("node") or "pi-roam" in comm):
        return False
    return any(t in ("/usr/bin/pi-roam", "/usr/sbin/pi-roam") or t.endswith("/dist/pi-roam.js") for t in toks)

def is_hermes(comm, toks):
    if comm == "hermes" or comm.startswith("hermes"):
        return True
    for t in toks:
        if t == "/opt/hermes-agent" or t.startswith("/opt/hermes-agent/"):
            return True
    if comm.startswith("python"):
        joined = " ".join(toks).lower()
        if "hermes" in joined:
            return True
    return False

lines = []
for name in sorted((p for p in os.listdir("/proc") if p.isdigit()), key=int):
    info = proc_info(name)
    if info is None:
        continue
    comm, start, toks = info
    if is_pi_roam_server(comm, toks):
        lines.append(f"server {name} {start} {comm}")
    if is_hermes(comm, toks):
        lines.append(f"hermes {name} {start} {comm}")

try:
    text = subprocess.check_output(["/usr/sbin/ss", "-ltnpH"], text=True, timeout=10)
    port_owners = {}
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        local = parts[3]
        port = local.rsplit(":", 1)[-1]
        if not port.isdigit():
            continue
        owners = port_owners.setdefault(port, set())
        found = re.findall(r'\("([^"]*)",pid=(\d+)', line)
        if found:
            for comm, pid in found:
                clean = re.sub(r"\s+", "_", comm) or "-"
                owners.add((pid, clean))
        else:
            owners.add(("0", "-"))
    for port in sorted(port_owners, key=int):
        for pid, comm in sorted(port_owners[port], key=lambda owner: (int(owner[0]), owner[1])):
            lines.append(f"port {port} {pid} {comm}")
except Exception as exc:
    lines.append(f"portscan-error {type(exc).__name__}")

with open(out, "w", encoding="utf-8") as f:
    f.write("\n".join(sorted(lines)) + "\n")
print(f"guard snapshot: {out} ({len(lines)} entries)")
PY
fi

if [ "$mode" = "compare" ]; then
	before="${2:?compare needs before file}"
	after="${3:?compare needs after file}"
	exec /usr/bin/python3 - "$before" "$after" <<'PY'
import sys

def load(path):
    out = {"server": set(), "hermes": set(), "ports": {}, "other": []}
    try:
        for line in open(path, encoding="utf-8"):
            line = line.rstrip("\n")
            if not line:
                continue
            kind, _, rest = line.partition(" ")
            if kind in ("server", "hermes"):
                out[kind].add(rest)
            elif kind == "port":
                bits = rest.split(" ", 2)
                if len(bits) < 2:
                    out["other"].append(line)
                    continue
                port, pid = bits[0], bits[1]
                comm = bits[2] if len(bits) > 2 else "-"
                out["ports"].setdefault(port, set()).add(f"{pid} {comm}")
            else:
                out["other"].append(line)
    except Exception as exc:
        print(f"GUARD FAIL cannot read {path}: {exc}")
        sys.exit(1)
    return out

def ephemeral_range():
    try:
        parts = open("/proc/sys/net/ipv4/ip_local_port_range", encoding="utf-8").read().split()
        return int(parts[0]), int(parts[1])
    except Exception:
        return 32768, 60999

def pids(entries):
    return {entry.split(" ", 1)[0] for entry in entries}

def display_owners(owners):
    shown = []
    for owner in sorted(owners, key=lambda item: (int(item.split(" ", 1)[0]) if item.split(" ", 1)[0].isdigit() else 0, item)):
        pid, _, comm = owner.partition(" ")
        shown.append("owner unknown" if pid == "0" else f"pid {pid} {comm}")
    return ", ".join(shown)

def is_real_owner(owner, real_pids):
    pid = owner.partition(" ")[0]
    return pid != "0" and pid in real_pids

b = load(sys.argv[1])
a = load(sys.argv[2])
ok = True

if not b["server"]:
    print("GUARD FAIL: no Pi Roam server was recorded before the run")
    ok = False
missing_servers = sorted(b["server"] - a["server"])
if missing_servers:
    ok = False
    print("GUARD FAIL: Pi Roam server gone or restarted (pid start comm):", "; ".join(missing_servers))

if not b["hermes"]:
    print("GUARD FAIL: no Hermes process was recorded before the run")
    ok = False
missing_hermes = sorted(b["hermes"] - a["hermes"])
if missing_hermes:
    ok = False
    print("GUARD FAIL: Hermes process gone or restarted (pid start comm):", "; ".join(missing_hermes))
new_hermes = sorted(a["hermes"] - b["hermes"])
if new_hermes:
    print("GUARD NOTE: new Hermes process(es) since before:", "; ".join(new_hermes))

low, high = ephemeral_range()
real_pids = pids(b["server"]) | pids(b["hermes"])
missing_ports = sorted(
    (port for port in b["ports"] if port not in a["ports"]),
    key=lambda port: int(port) if port.isdigit() else 0,
)
real_gone = []
non_ephemeral_gone = []
ephemeral_gone = []
for port in missing_ports:
    owners = b["ports"][port]
    label = f"{port} ({display_owners(owners)})"
    if any(is_real_owner(owner, real_pids) for owner in owners):
        real_gone.append(label)
    elif port.isdigit() and int(port) < low:
        non_ephemeral_gone.append(label)
    elif not port.isdigit():
        non_ephemeral_gone.append(label)
    else:
        ephemeral_gone.append(label)
if real_gone:
    ok = False
    print("GUARD FAIL: listening TCP port(s) of a real Pi Roam or Hermes process gone:", "; ".join(real_gone))
if non_ephemeral_gone:
    ok = False
    print(f"GUARD FAIL: listening TCP port(s) below the ephemeral range ({low}) gone:", "; ".join(non_ephemeral_gone))
if ephemeral_gone:
    print("GUARD NOTE: ephemeral listening TCP port(s) gone (unrelated programs only noted):", "; ".join(ephemeral_gone))
new_ports = sorted(
    (port for port in a["ports"] if port not in b["ports"]),
    key=lambda port: int(port) if port.isdigit() else 0,
)
if new_ports:
    print(
        "GUARD NOTE: new listening TCP port(s) (unrelated programs only noted):",
        "; ".join(f"{port} ({display_owners(a['ports'][port])})" for port in new_ports),
    )

for line in b["other"] + a["other"]:
    print("GUARD NOTE:", line)

if ok:
    print(
        f"GUARD OK: server={len(b['server'])} hermes={len(b['hermes'])} "
        f"ports={len(b['ports'])} non-ephemeral unchanged (ephemeral {low}-{high} may vary)"
    )
    sys.exit(0)
print("GUARD FAILED: a real service changed during the run (restart nothing; report it)")
sys.exit(1)
PY
fi

echo "usage: guard.sh snapshot <file> | compare <before> <after>" >&2
exit 2
