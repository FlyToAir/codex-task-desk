#!/usr/bin/env python3
"""Check Git objects and distribution archives without printing matched values."""
import argparse
import gzip
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

LIMIT = 64 * 1024 * 1024
RULES = {
    "本机目录": rb"(?:/(?:Users|home)/[\w.-]+/|[a-z]:\\+Users\\+[\w.-]+\\+)",
    "个人标识": rb"\b(?:ou_|on_|cli_)[a-z0-9_-]{16,}\b",
    "私有链接": rb"(?:[\w.-]+\.feishu\.cn/(?:docx|wiki|sheets)/[\w-]{8,}|git@(?!(?:host:group|git\.example\.org:team)/)[\w.-]+:[\w.-]+(?:/[\w.-]+)*/codex-task-desk\.git)",
    "仓库地址": rb"https?://(?:[a-z0-9-]+\.)+[a-z0-9-]+/[a-z0-9_.-]+/codex-task-desk(?:\.git|/|[\s\"'])",
    "密钥": rb"(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|ghp_|glpat-|github_pat_)[\w-]{20,})",
    "带凭据的地址": rb"https?://[^/\s:@]+:[^/\s@]+@",
    "本机状态文件": rb"(?:^|/)(?:update-source\.json|desk\.sqlite|\.env|auth\.json|runtime\.json|[^/]+\.pem)$",
}


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.PIPE)


def rules():
    labels = {key: re.compile(expr, re.I) for key, expr in RULES.items()}
    words = [Path.home().name, *os.getenv("TASK_DESK_PRIVATE_TERMS", "").split(",")]
    for prop in ("user.name", "user.email"):
        try:
            value = git("config", "--get", prop).decode().strip()
            if value and not value.endswith(".invalid"):
                words.append(value)
        except subprocess.CalledProcessError:
            pass
    words.extend(w.partition("@")[0] for w in list(words) if "@" in w)
    private = [re.escape(w.strip().encode()) for w in words if len(w.strip()) >= 5]
    if private:
        labels["本机身份信息"] = re.compile(b"|".join(private), re.I)
    return labels


def inspect(data, patterns, depth=0):
    if len(data) > LIMIT or depth > 4:
        raise ValueError("文件过大或压缩层级过深")
    if data.startswith(b"\x1f\x8b"):
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as stream:
            return inspect(stream.read(LIMIT + 1), patterns, depth+1)
    if data.startswith(b"PK\x03\x04"):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            hits = set()
            if sum(entry.file_size for entry in archive.infolist()) > LIMIT:
                raise ValueError("压缩包内容过大")
            for entry in archive.infolist():
                hits.update(inspect(entry.filename.encode(), patterns, depth+1))
                hits.update(inspect(archive.read(entry), patterns, depth+1))
            return hits
    return {name for name, expr in patterns.items() if expr.search(data)}


# These two immutable public releases contain their own GitHub raw URL.
# A different object, path, or base must pass the complete URL rules.
PUBLISHED = {
    b"6234c42379890fe6179b861279cad901388c26b02894c1ff05aad4e2d689d9bb",
    b"c3876a9f12d562e1efee88504acaacf3ddd3fce51f070b56ba30d19dc7092aa1",
}


def unchanged_release(base, name, data):
    if not base or not name.startswith(b"updates/"):
        return False
    digest = hashlib.sha256(data).hexdigest().encode()
    if digest not in PUBLISHED or name != b"updates/" + digest + b".json.gz":
        return False
    location = base + ":" + name.decode()
    exists = subprocess.run(["git", "cat-file", "-e", location], stderr=subprocess.DEVNULL)
    return exists.returncode == 0 and git("cat-file", "blob", location) == data


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", help="Remote commit already present, excluded from history checks")
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--artifact", action="append", default=[])
    args = parser.parse_args()
    patterns = rules()
    failed = False
    seen = set()

    base = None

    def check(label, data, name=b""):
        nonlocal failed
        hits = inspect(data, patterns)
        if hits == {"仓库地址"} and unchanged_release(base, name, data):
            print("已核对基线保留的公开历史更新包", label)
            return
        if hits:
            failed = True
            print("脱敏检查未通过", label, "、".join(sorted(hits)), file=sys.stderr)

    tip = git("rev-parse", "--verify", "--end-of-options", args.ref + "^{commit}").strip().decode()
    commits = [tip]
    if args.base:
        base = git("rev-parse", "--verify", "--end-of-options", args.base+"^{commit}").strip().decode()
        commits = git("rev-list", tip, "^"+base).decode().splitlines()
    for rev in commits:
        check(rev[:10], git("show", "-s", "--format=%an%n%ae%n%cn%n%ce%n%B", rev))
        for entry in git("ls-tree", "-rz", rev).split(b"\0"):
            if not entry:
                continue
            info, name = entry.split(b"\t", 1)
            _, kind, sha = info.split()
            check("文件名", name)
            if kind != b"blob" or (name, sha) in seen:
                continue
            seen.add((name, sha))
            check(sha[:10].decode(), git("cat-file", "blob", sha.decode()), name)
    for path in args.artifact:
        check("构建产物", Path(path).read_bytes())
    if failed:
        return 1
    print(f"脱敏检查通过 · {len(commits)} 个提交，{len(seen)} 个文件对象，{len(args.artifact)} 个构建产物")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (subprocess.CalledProcessError, ValueError, OSError, zipfile.BadZipFile, RuntimeError):
        sys.exit("未能完成脱敏检查，请核对提交范围与压缩文件。")
