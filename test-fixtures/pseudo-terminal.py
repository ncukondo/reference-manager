"""Runs a command in a pseudo terminal of 80 x 24 and presses keys, for tests of the real screen.

Usage: python3 pseudo-terminal.py '<JSON list of steps>' <command> [<argument>...]

Steps, one after another:
  {"wait": "text"}               until the text appears after what was waited for before
  {"send": "keys"}               press keys
  {"hold": "key", "seconds": 1}  as a key that is held: 30 times a second
  {"signal": "SIGINT"}           what the terminal does for Ctrl+C while the program does not read single keys
  {"sleep": 1}                   do nothing

Prints a JSON object with the exit code, the output without control sequences, an error if a text did not appear,
and the longest pause in seconds between two presses of a held key: on a busy computer it can be longer than that
of a real keyboard. Not for Windows, which has no pseudo terminals in Python.
"""

import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

TIMEOUT = 30
CONTROL = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b[=>]|\r")


def is_handled(pid, number):
    """Whether the program has a handler for the signal. None if that cannot be told (only on Linux)"""
    try:
        with open(f"/proc/{pid}/status", encoding="utf-8") as status:
            caught = [line.split()[1] for line in status if line.startswith("SigCgt:")]
        return bool(int(caught[0], 16) >> (number - 1) & 1) if caught else None
    except OSError:
        return None


def main():
    steps = json.loads(sys.argv[1])
    pid, fd = pty.fork()
    if pid == 0:
        # Set here, so that the size is there before the program looks at it
        fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
        os.execvp(sys.argv[2], sys.argv[2:])
    raw = b""
    seen = 0
    is_open = True

    def read(seconds):
        """What the program writes within that time. The end of the output ends it early"""
        nonlocal raw, is_open
        end = time.monotonic() + seconds
        while is_open:
            left = end - time.monotonic()
            if left < 0 or not select.select([fd], [], [], left)[0]:
                return
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            is_open = data != b""
            raw += data
            if seconds == 0:
                return

    def text():
        return CONTROL.sub("", raw.decode("utf-8", "replace"))

    error = None
    handled = None
    longest_pause = 0
    for step in steps:
        if "wait" in step:
            end = time.monotonic() + TIMEOUT
            while step["wait"] not in text()[seen:]:
                if not is_open or time.monotonic() > end:
                    error = "Not shown: " + step["wait"]
                    break
                read(0.02)
            if error:
                break
            seen += text()[seen:].index(step["wait"]) + len(step["wait"])
        elif "send" in step:
            os.write(fd, step["send"].encode())
        elif "hold" in step:
            end = time.monotonic() + step["seconds"]
            last = time.monotonic()
            while time.monotonic() < end and is_open:
                longest_pause = max(longest_pause, time.monotonic() - last)
                last = time.monotonic()
                os.write(fd, step["hold"].encode())
                read(1 / 30)
        elif "signal" in step:
            number = signal.Signals[step["signal"]]
            started = time.monotonic()
            handled = [[0, is_handled(pid, number)]]
            os.kill(pid, number)
            # When the program stops or starts to handle the signal, in milliseconds after it
            while time.monotonic() - started < 0.3:
                now = is_handled(pid, number)
                if now != handled[-1][1]:
                    handled.append([round((time.monotonic() - started) * 1000, 2), now])
        elif "sleep" in step:
            read(step["sleep"])
    if error is None:
        read(TIMEOUT)
        if is_open:
            error = "Still running"
    if is_open:
        os.kill(pid, signal.SIGKILL)
    status = os.waitpid(pid, 0)[1]
    result = {"code": os.waitstatus_to_exitcode(status), "output": text(), "error": error}
    ending = {"handled": handled, "rawEnd": raw[-80:].decode("utf-8", "replace")}
    print(json.dumps({**result, "longestPause": longest_pause, "ending": ending}))


main()
