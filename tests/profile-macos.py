"""Sample a running Herdr desktop without changing its layout or power settings."""
import argparse
import json
import platform
import re
import statistics
import subprocess
import time


def output(*args):
    return subprocess.check_output(args, text=True, timeout=5).strip()


def battery():
    status = output("pmset", "-g", "batt")
    percent = re.search(r"(\d+)%", status)
    return {"source": status.split("'")[1], "percent": int(percent[1]) if percent else None}


def sample(pid):
    elapsed, rss = output("ps", "-p", pid, "-o", "time=,rss=").split()
    seconds = 0
    for part in elapsed.split(":"):
        seconds = seconds * 60 + float(part)
    return time.monotonic(), seconds, int(rss) / 1024


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=300)
    args = parser.parse_args()
    if args.seconds < 1:
        parser.error("Set a positive duration")
    pids = output("pgrep", "-x", "Herdr").splitlines()
    if len(pids) != 1:
        parser.error("Run exactly one Herdr desktop")
    power = battery()
    start, cpu, first = sample(pids[0])
    memory = [first]
    now = start
    while now - start < args.seconds:
        time.sleep(min(5, args.seconds - (now - start)))
        now, end_cpu, rss = sample(pids[0])
        memory.append(rss)
    print(json.dumps(dict(architecture=platform.machine(), macOS=platform.mac_ver()[0],
                          desktop=output("herdr-app", "--version"), seconds=round(now - start, 2),
                          cpu_percent_one_core=round(100 * (end_cpu - cpu) / (now - start), 2),
                          median_rss_mib=round(statistics.median(memory), 1),
                          peak_sampled_rss_mib=round(max(memory), 1),
                          battery_start=power, battery_end=battery()), indent=2))
