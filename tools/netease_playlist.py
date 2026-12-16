#!/usr/bin/env python3
"""把一张公开的网易云音乐歌单导出成黑胶装盘台能导入的 JSON。

用法：
    python tools/netease_playlist.py <歌单链接或歌单 id> [-o 我的歌单.json]

    python tools/netease_playlist.py "https://music.163.com/#/playlist?id=3778678"
    python tools/netease_playlist.py 3778678 -o 热歌榜.json

导出后，在黑胶装盘台里点「导入歌单」→「选择文件…」选这个 JSON。

说明：
- 这是一个可选的小工具，不是黑胶装盘台的一部分。装盘台本身不联网，联网的只有这个脚本。
- 它读的是网易云音乐网页版用的接口，不是官方开放的 API：随时可能失效，也请不要高频调用。
- 只读歌单里的歌名、歌手、专辑、时长和收藏时间，不下载任何音频，也不处理加密文件。
- 只支持公开歌单（不登录、不带 Cookie）。读不到的话，先在网易云里把歌单设成公开。
- 只用 Python 标准库，不需要安装别的东西。
"""
import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request

HEADERS = {"User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/"}
BATCH = 300          # 每次查多少首歌的详情
PAUSE = 0.5          # 两次请求之间停多久（秒）


def call(url, form=None):
    data = urllib.parse.urlencode(form).encode() if form else None
    req = urllib.request.Request(url, data=data, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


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
    added = {t["id"]: t.get("at") for t in pl.get("trackIds", [])}
    ids = list(added)
    songs = {}
    for i in range(0, len(ids), BATCH):
        chunk = ids[i:i + BATCH]
        d = call("https://music.163.com/api/v3/song/detail", {"c": json.dumps([{"id": x} for x in chunk])})
        for s in d.get("songs", []):
            songs[s["id"]] = s
        print(f"  {min(i + BATCH, len(ids))} / {len(ids)}", file=sys.stderr)
        time.sleep(PAUSE)
    out = []
    for sid in ids:                      # 保持歌单里的顺序（网易云是最近收藏的在前）
        s = songs.get(sid)
        if not s or not s.get("name"):
            continue                     # 已下架、查不到详情的歌
        artists = [a["name"] for a in s.get("ar", []) if a.get("name")]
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
    a = ap.parse_args()
    pid = playlist_id(a.playlist)
    print(f"正在读取歌单 {pid} …", file=sys.stderr)
    data, total = fetch(pid)
    name = a.output or re.sub(r'[\\/:*?"<>|]', "_", data["name"]) + ".json"
    with open(name, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    lost = total - len(data["songs"])
    print(f"已导出「{data['name']}」{len(data['songs'])} 首" + (f"（另有 {lost} 首已下架或查不到，没有收）" if lost else "") + f" → {name}", file=sys.stderr)


if __name__ == "__main__":
    main()
