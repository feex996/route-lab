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
BUILD = ROOT / 'build'
ANDROID_NS = '{http://schemas.android.com/apk/res/android}'


def run(*args):
    print('+', ' '.join(map(str, args)), flush=True)
    subprocess.run([str(x) for x in args], check=True, cwd=ROOT)


def find_file(candidates, label):
    for path in candidates:
        if path and path.is_file():
            return path.resolve()
    raise SystemExit('Missing ' + label + ': ' + ', '.join(str(p) for p in candidates if p))


def main():
    for tool in ('java', 'javac', 'keytool'):
        if not shutil.which(tool):
            raise SystemExit('Missing tool: ' + tool)
    manifest = ET.parse(ROOT / 'app' / 'AndroidManifest.xml').getroot()
    version = manifest.attrib[ANDROID_NS + 'versionName']
    if not version or any(c not in '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-_' for c in version):
        raise SystemExit('Unsafe versionName in AndroidManifest.xml')
    uses_sdk = manifest.find('uses-sdk')
    min_sdk = uses_sdk.attrib[ANDROID_NS + 'minSdkVersion']
    target_sdk = uses_sdk.attrib[ANDROID_NS + 'targetSdkVersion']

    android_jar = find_file([
        SDK / ('android-' + target_sdk) / 'android.jar',
        SDK / 'platforms' / ('android-' + target_sdk) / 'android.jar',
    ], 'Android platform JAR')
    suffix = '.exe' if os.name == 'nt' else ''
    build_tool_dirs = [SDK / 'build-tools']
    if (SDK / 'build-tools').is_dir():
        build_tool_dirs += sorted((p for p in (SDK / 'build-tools').iterdir() if p.is_dir()), reverse=True)
    aapt = find_file([p / ('aapt' + suffix) for p in build_tool_dirs], 'aapt')
    tool_dir = aapt.parent
    r8 = find_file([SDK / 'r8-8.7.18.jar', tool_dir / 'lib' / 'd8.jar'], 'R8/D8 JAR')
    zipalign_which = shutil.which('zipalign')
    zipalign = find_file([tool_dir / ('zipalign' + suffix), Path(zipalign_which) if zipalign_which else None], 'zipalign')
    signer_jar = tool_dir / 'lib' / 'apksigner.jar'
    if signer_jar.is_file():
        signer_cmd = ['java', '-jar', str(signer_jar.resolve())]
    elif shutil.which('apksigner'):
        signer_cmd = ['apksigner']
    else:
        raise SystemExit('Missing tool: apksigner')

    for name in ('classes', 'dex', 'generated', 'android-data', 'outputs'):
        path = BUILD / name
        if name in ('classes', 'dex', 'generated') and path.is_dir():
            shutil.rmtree(path)
        path.mkdir(parents=True, exist_ok=True)
    os.environ['ANDROID_DATA'] = str(BUILD / 'android-data')
    run(aapt, 'package', '-f', '-M', ROOT / 'app' / 'AndroidManifest.xml',
        '-S', ROOT / 'app' / 'res', '-A', ROOT / 'app' / 'assets', '-I', android_jar,
        '-J', BUILD / 'generated', '--min-sdk-version', min_sdk, '--target-sdk-version', target_sdk,
        '-F', BUILD / 'base.apk')
    sources = sorted((ROOT / 'app' / 'src').rglob('*.java')) + sorted((BUILD / 'generated').rglob('*.java'))
    run('javac', '-J-Duser.language=en', '-Xlint:-options', '-encoding', 'UTF-8', '--release', '8',
        '-classpath', android_jar, '-d', BUILD / 'classes', *sources)
    classes_jar = BUILD / 'classes.jar'
    with zipfile.ZipFile(classes_jar, 'w', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted((BUILD / 'classes').rglob('*.class')):
            archive.write(path, path.relative_to(BUILD / 'classes').as_posix())
    run('java', '-cp', r8, 'com.android.tools.r8.D8', '--min-api', min_sdk, '--lib', android_jar,
        '--output', BUILD / 'dex', classes_jar)
    unsigned = BUILD / 'unsigned.apk'
    shutil.copyfile(BUILD / 'base.apk', unsigned)
    with zipfile.ZipFile(unsigned, 'a', zipfile.ZIP_DEFLATED) as archive:
        for path in sorted((BUILD / 'dex').glob('classes*.dex')):
            archive.write(path, path.name)
    run(zipalign, '-f', '4', unsigned, BUILD / 'aligned.apk')
    keys = ROOT / '.signing'
    keys.mkdir(exist_ok=True)
    keystore = Path(os.environ.get('ROUTE_LAB_KEYSTORE', str(keys / 'route-lab-local.p12'))).expanduser()
    alias = os.environ.get('ROUTE_LAB_KEY_ALIAS', 'route-lab')
    if 'ROUTE_LAB_KEYSTORE' in os.environ:
        if not keystore.is_file():
            raise SystemExit('Missing ROUTE_LAB_KEYSTORE: ' + str(keystore))
        if not os.environ.get('ROUTE_LAB_STORE_PASSWORD'):
            raise SystemExit('Set ROUTE_LAB_STORE_PASSWORD when using ROUTE_LAB_KEYSTORE')
        if 'ROUTE_LAB_KEY_PASSWORD' not in os.environ:
            os.environ['ROUTE_LAB_KEY_PASSWORD'] = os.environ['ROUTE_LAB_STORE_PASSWORD']
        ks_pass_arg = 'env:ROUTE_LAB_STORE_PASSWORD'
        key_pass_arg = 'env:ROUTE_LAB_KEY_PASSWORD'
    else:
        if not keystore.exists():
            run('keytool', '-genkeypair', '-noprompt', '-keystore', keystore, '-storetype', 'PKCS12',
                '-storepass', 'route-lab-local', '-keypass', 'route-lab-local', '-alias', alias,
                '-dname', 'CN=Route Lab Local Build', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000')
            keystore.chmod(0o600)
        ks_pass_arg = 'pass:route-lab-local'
        key_pass_arg = 'pass:route-lab-local'
    output = BUILD / 'outputs' / ('route-lab-' + version + '.apk')
    run(*signer_cmd, 'sign', '--ks', keystore, '--ks-key-alias', alias,
        '--ks-pass', ks_pass_arg, '--key-pass', key_pass_arg,
        '--out', output, BUILD / 'aligned.apk')
    run(*signer_cmd, 'verify', '--verbose', output)
    run(zipalign, '-c', '4', output)
    run(aapt, 'dump', 'badging', output)
    print('SHA256:', hashlib.sha256(output.read_bytes()).hexdigest())
    print('APK:', output, f'({output.stat().st_size:,} bytes)')


if __name__ == '__main__':
    main()
