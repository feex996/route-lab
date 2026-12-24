#!/usr/bin/env python3
"""Small reproducible Android build; uses JDK + ARM64 aapt + Google's D8."""
from pathlib import Path
import hashlib
import os
import shutil
import subprocess
import sys
import zipfile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent
SDK = Path(os.environ.get('ROUTE_LAB_SDK', str(ROOT.parent / '.android-port-tools')))
ANDROID_JAR = SDK / 'android-35' / 'android.jar'
R8 = SDK / 'r8-8.7.18.jar'
AAPT = SDK / 'build-tools' / 'aapt'
BUILD = ROOT / 'build'


def run(*args):
    print('+', ' '.join(map(str, args)), flush=True)
    subprocess.run([str(x) for x in args], check=True, cwd=ROOT)


def main():
    for tool in ('java', 'javac', 'keytool', 'zipalign', 'apksigner'):
        if not shutil.which(tool):
            raise SystemExit('Missing tool: ' + tool)
    for path in (ANDROID_JAR, R8, AAPT):
        if not path.is_file():
            raise SystemExit('Missing SDK component: ' + str(path))
    for name in ('classes', 'dex', 'generated', 'android-data', 'outputs'):
        path = BUILD / name
        if name in ('classes', 'dex', 'generated') and path.is_dir():
            shutil.rmtree(path)
        path.mkdir(parents=True, exist_ok=True)
    os.environ['ANDROID_DATA'] = str(BUILD / 'android-data')
    run(AAPT, 'package', '-f', '-M', ROOT / 'app' / 'AndroidManifest.xml',
        '-S', ROOT / 'app' / 'res', '-A', ROOT / 'app' / 'assets', '-I', ANDROID_JAR,
        '-J', BUILD / 'generated', '--min-sdk-version', '26', '--target-sdk-version', '35',
        '-F', BUILD / 'base.apk')
    sources = sorted((ROOT / 'app' / 'src').rglob('*.java')) + sorted((BUILD / 'generated').rglob('*.java'))
    run('javac', '-encoding', 'UTF-8', '--release', '8', '-classpath', ANDROID_JAR,
        '-d', BUILD / 'classes', *sources)
    classes_jar = BUILD / 'classes.jar'
    with zipfile.ZipFile(classes_jar, 'w', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted((BUILD / 'classes').rglob('*.class')):
            archive.write(path, str(path.relative_to(BUILD / 'classes')))
    run('java', '-cp', R8, 'com.android.tools.r8.D8', '--min-api', '26', '--lib', ANDROID_JAR,
        '--output', BUILD / 'dex', classes_jar)
    unsigned = BUILD / 'unsigned.apk'
    shutil.copyfile(BUILD / 'base.apk', unsigned)
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted((BUILD / 'dex').glob('classes*.dex')):
            archive.write(path, path.name)
    run('zipalign', '-f', '4', unsigned, BUILD / 'aligned.apk')
    keys = ROOT / '.signing'
    keys.mkdir(exist_ok=True)
    keystore = keys / 'route-lab-local.p12'
    if not keystore.exists():
        run('keytool', '-genkeypair', '-noprompt', '-keystore', keystore, '-storetype', 'PKCS12',
            '-storepass', 'route-lab-local', '-keypass', 'route-lab-local', '-alias', 'route-lab',
            '-dname', 'CN=Route Lab Local Build', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000')
        keystore.chmod(0o600)
    manifest = ET.parse(ROOT / 'app' / 'AndroidManifest.xml').getroot()
    version = manifest.attrib['{http://schemas.android.com/apk/res/android}versionName']
    if not version or any(c not in '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-_' for c in version):
        raise SystemExit('Unsafe versionName in AndroidManifest.xml')
    output = BUILD / 'outputs' / ('route-lab-' + version + '.apk')
    run('apksigner', 'sign', '--ks', keystore, '--ks-key-alias', 'route-lab',
        '--ks-pass', 'pass:route-lab-local', '--key-pass', 'pass:route-lab-local',
        '--out', output, BUILD / 'aligned.apk')
    run('apksigner', 'verify', '--verbose', output)
    run('zipalign', '-c', '4', output)
    run(AAPT, 'dump', 'badging', output)
    print('SHA256:', hashlib.sha256(output.read_bytes()).hexdigest())
    print('APK:', output, f'({output.stat().st_size:,} bytes)')


if __name__ == '__main__':
    main()
