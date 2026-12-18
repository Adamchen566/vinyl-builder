#!/usr/bin/env python3
"""把一张公开的网易云音乐歌单导出成黑胶装盘台能导入的 JSON。

用法：
    python tools/netease_playlist.py <歌单链接或歌单 id> [-o 我的歌单.json] [--force]

    python tools/netease_playlist.py "https://music.163.com/#/playlist?id=3778678"
    python tools/netease_playlist.py 3778678 -o 热歌榜.json

导出后，在黑胶装盘台里点「导入歌单」→「选择文件…」选这个 JSON。
同名的文件已经在的话不会覆盖，除非加 --force。

说明：
- 这是一个可选的小工具，不是黑胶装盘台的一部分。装盘台本身不联网，联网的只有这个脚本。
- 它读的是网易云音乐网页版用的接口，不是官方开放的 API：随时可能失效，也请不要高频调用。
- 只读歌单里的歌名、歌手、专辑、时长和收藏时间，不下载任何音频，也不处理加密文件。
- 只支持公开歌单（不登录、不带 Cookie）。读不到的话，先在网易云里把歌单设成公开。
- 只用 Python 标准库，不需要安装别的东西。
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/"}
BATCH = 300          # 每次查多少首歌的详情
PAUSE = 0.5          # 两次请求之间停多久（秒）


def call(url, form=None):
    data = urllib.parse.urlencode(form).encode() if form else None
    req = urllib.request.Request(url, data=data, headers=HEADERS)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"网易云的接口拒绝了请求（HTTP {e.code}）。可能是请求太频繁，过一会儿再试；也可能是接口变了。")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        sys.exit(f"连不上网易云：{getattr(e, 'reason', e)}。检查一下网络再试。")
    except ValueError:
        sys.exit("网易云返回的内容读不懂，多半是接口变了。这个脚本读的不是官方开放的接口，随时可能失效。")


def playlist_id(text):
    m = re.search(r"(?:[?&#/]id=|playlist/)(\d+)", text) or re.fullmatch(r"\s*(\d+)\s*", text)
    if not m:
        sys.exit("没有认出歌单 id：请给歌单链接（里面带 id=数字），或者直接给数字 id")
    return m.group(1)


def fetch(pid):
    r = call("https://music.163.com/api/v6/playlist/detail", {"id": pid, "n": 100000, "s": 0})
    pl = r.get("playlist")
    if r.get("code") != 200 or not pl:
        sys.exit(f"读不到这张歌单（接口返回 code={r.get('code')}）。只支持公开歌单；也可能是接口变了。")
    added = {t["id"]: t.get("at") for t in pl.get("trackIds") or [] if isinstance(t, dict) and "id" in t}
    ids = list(added)
    if not ids:
        sys.exit("这张歌单里没有歌，或者它不是公开的。")
    songs = {}
    for i in range(0, len(ids), BATCH):
        chunk = ids[i:i + BATCH]
        d = call("https://music.163.com/api/v3/song/detail", {"c": json.dumps([{"id": x} for x in chunk])})
        for s in d.get("songs") or []:
            if isinstance(s, dict) and "id" in s:
                songs[s["id"]] = s
        print(f"  {min(i + BATCH, len(ids))} / {len(ids)}", file=sys.stderr)
        time.sleep(PAUSE)
    out = []
    for sid in ids:                      # 保持歌单里的顺序（网易云是最近收藏的在前）
        s = songs.get(sid)
        if not s or not s.get("name"):
            continue                     # 已下架、查不到详情的歌
        artists = [a["name"] for a in s.get("ar") or [] if a.get("name")]
        if not artists:
            continue
        item = {
            "id": sid,                   # 用网易云的歌曲 id 当 id：以后重新导出，听歌记录还能对上
            "neteaseId": sid,
            "title": s["name"],
            "artists": artists,
            "album": (s.get("al") or {}).get("name") or "",
            "durationMs": s.get("dt") or 0,
        }
        if added.get(sid):
            item["addedAt"] = added[sid]
        out.append(item)
    return {"name": pl.get("name") or f"网易云歌单 {pid}", "source": "netease", "songs": out}, len(ids)


def main():
    ap = argparse.ArgumentParser(description="把公开的网易云歌单导出成黑胶装盘台能导入的 JSON")
    ap.add_argument("playlist", help="歌单链接或歌单 id")
    ap.add_argument("-o", "--output", help="输出文件名（默认：歌单名.json）")
    ap.add_argument("--force", action="store_true", help="同名的文件已经在的话，覆盖它")
    a = ap.parse_args()
    for stream in (sys.stdout, sys.stderr):      # 歌单名里的表情符号，有的终端显示不了：换成问号，不要报错
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    pid = playlist_id(a.playlist)
    if a.output and os.path.exists(a.output) and not a.force:
        sys.exit(f"「{a.output}」已经在了，没有覆盖。换一个文件名，或者加 --force。")
    print(f"正在读取歌单 {pid} …", file=sys.stderr)
    data, total = fetch(pid)
    if not data["songs"]:
        sys.exit("歌单里的歌都查不到详情（已下架，或者接口变了），没有导出。")
    name = a.output or (re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", data["name"]).strip(" .")[:80] or f"playlist-{pid}") + ".json"
    try:
        with open(name, "w" if a.force else "x", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
    except FileExistsError:
        sys.exit(f"「{name}」已经在了，没有覆盖。用 -o 换一个文件名，或者加 --force。")
    except OSError as e:
        sys.exit(f"写不了「{name}」：{e.strerror or e}")
    lost = total - len(data["songs"])
    print(f"已导出「{data['name']}」{len(data['songs'])} 首" + (f"（另有 {lost} 首已下架或查不到，没有收）" if lost else "") + f" → {name}", file=sys.stderr)


if __name__ == "__main__":
    main()
