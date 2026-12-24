"""Runs a command in a pseudo terminal of 80 x 24 and presses keys, for tests of the real screen.

Usage: python3 pseudo-terminal.py '<JSON list of steps>' <command> [<argument>...]

Steps, one after another:
  {"wait": "text"}               until the text appears after what was waited for before
  {"send": "keys"}               press keys
  {"hold": "key", "seconds": 1}  as a key that is held: 30 times a second
  {"signal": "SIGINT"}           what the terminal does for Ctrl+C while the program does not read single keys
  {"touch": "path"}              create a file
  {"exists": "path"}             until the file is there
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
            left = max(0, end - time.monotonic())
            if not select.select([fd], [], [], left)[0]:
                return
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            is_open = data != b""
            raw += data
            if left == 0:
                return

    def press(keys):
        try:
            os.write(fd, keys.encode())
        except OSError:
            pass  # The program has ended. read() notices it, and keeps what is still to be read

    def text():
        return CONTROL.sub("", raw.decode("utf-8", "replace"))

    error = None
    longest_pause = 0
    pause = None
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
            press(step["send"])
        elif "hold" in step:
            start = last = time.monotonic()
            while time.monotonic() < start + step["seconds"] and is_open:
                began = time.monotonic()
                press(step["hold"])
                pressed = time.monotonic()
                if pressed - last > longest_pause:
                    longest_pause = pressed - last
                    # Whether the terminal did not take the key, or this program was late
                    pause = {"after": round(began - start, 3), "blocked": round(pressed - began, 3)}
                last = pressed
                # Without sleeping: macOS makes short sleeps of a program in the background much longer
                while time.monotonic() < pressed + 1 / 30 and is_open:
                    read(0)
        elif "signal" in step:
            os.kill(pid, signal.Signals[step["signal"]])
        elif "touch" in step:
            open(step["touch"], "w").close()
        elif "exists" in step:
            end = time.monotonic() + TIMEOUT
            while not os.path.exists(step["exists"]) and time.monotonic() < end and is_open:
                read(0.02)
            if not os.path.exists(step["exists"]):
                error = "Not created: " + step["exists"]
                break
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
    print(json.dumps({**result, "longestPause": longest_pause, "pause": pause}))


main()
