#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
圣诞树本地服务。

为什么不用 `python -m http.server`：
    它不发任何缓存控制头，浏览器会按启发式规则缓存 ES Module。
    改了 .js 之后刷新页面，浏览器仍然用旧的模块，
    就会出现 "does not provide an export named ..." 这种看似代码错误、
    实际是缓存没更新的问题。

这里统一加上 no-store，每次请求都拿最新文件。
"""

import http.server
import socketserver
import os
import sys

PORT = int(os.environ.get("XMAS_PORT", "8899"))
ROOT = os.path.dirname(os.path.abspath(__file__))


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        # 允许本地 file 场景下的跨源调试
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, fmt, *args):
        # 只打印错误，避免刷屏
        if str(args[1] if len(args) > 1 else "")[:1] in ("4", "5"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def main():
    os.chdir(ROOT)
    socketserver.TCPServer.allow_reuse_address = True
    try:
        with socketserver.ThreadingTCPServer(("127.0.0.1", PORT), NoCacheHandler) as httpd:
            httpd.daemon_threads = True
            print("  Christmas Tree")
            print("  URL   : http://127.0.0.1:%d/" % PORT)
            print("  Stop  : press Ctrl+C or close this window")
            print("")
            httpd.serve_forever()
    except OSError as e:
        print("  [ERROR] Cannot start server on port %d: %s" % (PORT, e))
        print("  Try setting XMAS_PORT to another value.")
        input("  Press Enter to exit...")


if __name__ == "__main__":
    main()
