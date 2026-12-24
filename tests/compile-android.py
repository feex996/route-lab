#!/usr/bin/env python3
"""Compile every production Java source against an Android SDK android.jar.

This is a type/API check, not an APK/resource build or device test. A temporary
R.drawable symbol class is generated from res/drawable names; its numeric values
are placeholders and are never packaged into an application.
"""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    javac = shutil.which('javac')
    if not javac:
        raise SystemExit('Missing tool on PATH: javac')
    android_jar = Path(os.environ.get('ANDROID_JAR', 'missing-android.jar')).expanduser()
    if not android_jar.is_file():
        raise SystemExit('Set ANDROID_JAR to the official Android API 35 android.jar')
    sources = sorted((ROOT / 'app' / 'src').rglob('*.java'))
    drawables = sorted({p.stem for p in (ROOT / 'app' / 'res' / 'drawable').iterdir() if p.is_file()})
    with tempfile.TemporaryDirectory(prefix='route-lab-api-check-') as directory:
        work = Path(directory)
        symbols = work / 'R.java'
        fields = '\n'.join('public static final int %s = %d;' % (name, i + 1)
                           for i, name in enumerate(drawables))
        symbols.write_text('package dev.dsh.routelab; public final class R {\n'
                           'public static final class drawable {\n' + fields + '\n}}\n', encoding='utf-8')
        classes = work / 'classes'
        classes.mkdir()
        subprocess.run([javac, '-encoding', 'UTF-8', '--release', '8',
                        '-classpath', str(android_jar.resolve()), '-d', str(classes),
                        *map(str, sources), str(symbols)], check=True)
    print('PASS: %d production Java sources compile against Android API 35 '
          '(temporary R symbols; not an APK or device test)' % len(sources))


if __name__ == '__main__':
    main()
