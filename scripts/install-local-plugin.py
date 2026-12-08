#!/usr/bin/env python3
"""Update an existing Magpie Mobile installation while keeping its registered path."""
import argparse
import fcntl
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tarfile
import tempfile
import time
import urllib.request


PACKAGE_NAME = 'magpie-plugin-mobile-full'
LEGACY_PACKAGE_NAME = 'magpie-plugin-mobile'
CLIENT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def stage(archive, releases):
    with tarfile.open(archive, 'r:gz') as package:
        members = package.getmembers()
        for member in members:
            parts = PurePosixPath(member.name).parts
            if not parts or parts[0] != 'package' or '..' in parts or not (member.isfile() or member.isdir()):
                raise ValueError('安装包包含不支持的路径或文件类型')
        folder = Path(tempfile.mkdtemp(prefix='release-', dir=releases))
        package.extractall(folder, members)
    release = folder / 'package'
    manifest = json.loads((release / 'package.json').read_bytes())
    if (manifest.get('name') != PACKAGE_NAME
            or manifest['magpie']['page']['file'] != 'page/boot.html'
            or manifest['main'] != './src/index.js'):
        raise ValueError('请使用此仓库构建的 Magpie Mobile 插件包')
    for name in ('page/boot.html', 'page/boot.js', 'src/host/index.js', 'src/page/page.html', 'src/page/page.js'):
        if not (release / name).stat().st_size:
            raise ValueError(f'安装包缺少有效文件 {name}')
    # Magpie 0.1.5646 stamps a symlinked root with its target's modification time.
    os.utime(release, None)
    return release


def write_registry(path, expected, replacement):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.mobile-registry-', delete=False) as tmp:
        temp = Path(tmp.name)
        os.fchmod(tmp.fileno(), stat.S_IMODE(path.stat().st_mode))
        tmp.write(replacement)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        if path.read_bytes() != expected:
            raise ValueError('Magpie 插件列表有并发更改，请重新执行更新')
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def point_to(entry, release):
    with tempfile.TemporaryDirectory(prefix='.mobile-link-', dir=entry.parent) as temp:
        link = Path(temp) / 'current'
        link.symlink_to(release, target_is_directory=True)
        os.replace(link, entry)


def listener(port):
    result = subprocess.run(['/usr/sbin/lsof', '-tiTCP:' + str(port), '-sTCP:LISTEN'],
                            capture_output=True, text=True, check=False, timeout=3)
    return result.stdout.strip()


def get(port, path, token=None):
    request = urllib.request.Request(f'http://127.0.0.1:{port}{path}')
    if token:
        request.add_header('X-Magpie-Bridge', token)
    with CLIENT.open(request, timeout=3) as response:
        return response.read()


def runtime_status(port):
    page = get(port, '/')
    match = re.search(rb'name="bridge-session" content="([^"]+)"', page)
    if not match:
        raise ValueError('端口上的服务没有返回 Magpie Mobile 绑定页面')
    return json.loads(get(port, '/api/status', match[1].decode('ascii')))


def wait_for_release(port, release, old_process, baseline):
    expected = (release / 'src/page/page.js').read_bytes()
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        process = listener(port)
        if process and process != old_process:
            try:
                status = runtime_status(port)
                if baseline is not None:
                    devices = {d['mobileId'] for d in status['devices']}
                    unchanged = (devices == {d['mobileId'] for d in baseline['devices']}
                                 and status['transport']['mode'] == baseline['transport']['mode']
                                 and (status['connected'] or not baseline['connected']))
                else:
                    unchanged = True
                if unchanged and get(port, '/page.js') == expected:
                    return
            except (OSError, ValueError, KeyError):
                pass
        time.sleep(0.7)
    raise ValueError('新绑定服务未在预期时间通过页面、连接方式和配对数据检查')


def install(archive):
    home = Path.home()
    store = home / '.local/share/magpie-mobile'
    registry = Path(os.environ.get('XDG_CONFIG_HOME') or home / '.config') / 'magpie/plugins.json'
    entry = store / 'current'
    releases = store / 'releases'
    releases.mkdir(parents=True, exist_ok=True)
    with (store / '.local-install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        original = registry.read_bytes()
        config = json.loads(original)
        local = [plugin for plugin in config['plugins'] if not plugin.get('off')
                 and (plugin.get('spec') == str(entry) or str(plugin.get('spec', '')).startswith(str(store / 'plugin-')))]
        if len(local) != 1:
            raise ValueError('需要一条已启用的 Magpie Mobile 本地安装记录')
        registered = local[0]
        previous = Path(registered['spec'])
        migrating = previous != entry
        if entry.exists() or entry.is_symlink():
            if not entry.is_symlink():
                raise ValueError('固定入口已被其它文件占用')
            target = entry.resolve()
            legacy_release = target.parent == store.resolve() and target.name.startswith('plugin-')
            if not target.is_relative_to(releases.resolve()) and not legacy_release:
                raise ValueError('固定入口指向非 Magpie Mobile 发行目录')
        manifest = json.loads((previous / 'package.json').read_bytes())
        if manifest.get('name') not in (PACKAGE_NAME, LEGACY_PACKAGE_NAME):
            raise ValueError('当前本地目录对应的插件不是 Magpie Mobile')
        old_release = entry.resolve() if entry.is_symlink() else None
        port = int((registered.get('options') or {}).get('port', 45673))
        release = stage(archive, releases)
        try:
            baseline = runtime_status(port)
        except (OSError, ValueError):
            print('更新前绑定服务未应答，将检查新进程和页面。')
            baseline = None
        old_process = listener(port)
        replacement = None
        if migrating:
            registered['spec'] = str(entry)
            replacement = (json.dumps(config, ensure_ascii=False, indent=2) + '\n').encode()
        point_to(entry, release)
        changed_registry = False
        try:
            if replacement is not None:
                write_registry(registry, original, replacement)
                changed_registry = True
            wait_for_release(port, release, old_process, baseline)
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired, KeyboardInterrupt):
            if old_release is not None:
                point_to(entry, old_release)
            else:
                point_to(entry, previous)
            if changed_registry:
                write_registry(registry, replacement, original)
            raise
    print(f'本机插件已更新，固定入口为 {entry}')
    if migrating:
        print('首次迁移后，在 Magpie 打开「插件」，再返回「移动端操控」。如仍显示错误，点「重试」。')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    arguments = parser.parse_args()
    try:
        install(arguments.archive)
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f'本机插件更新未完成。{error}\n')
