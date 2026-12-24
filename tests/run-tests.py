#!/usr/bin/env python3
"""Run all device-free regressions with Node, a JDK and an org.json JAR."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def run(*args, env=None):
    print('+', ' '.join(map(str, args)), flush=True)
    subprocess.run([str(arg) for arg in args], cwd=ROOT, env=env, check=True)


def main():
    tools = {}
    for name in ('node', 'java', 'javac'):
        tools[name] = shutil.which(name)
        if not tools[name]:
            raise SystemExit('Missing tool on PATH: ' + name)
    json_path = os.environ.get('JSON_JAR')
    if not json_path or not Path(json_path).expanduser().is_file():
        raise SystemExit('Set JSON_JAR to an org.json JAR (for example json-20240303.jar)')
    json_jar = Path(json_path).expanduser().resolve()
    if not (ROOT / '.qa' / 'node_modules' / 'linkedom').is_dir():
        raise SystemExit('Install UI test dependencies first: npm --prefix .qa ci --ignore-scripts')
    env = dict(os.environ, JSON_JAR=str(json_jar))

    run(tools['node'], '--check', ROOT / 'app' / 'assets' / 'app.js')
    run(tools['node'], ROOT / 'tests' / 'ui-test.cjs')
    names = ('RouteEngine', 'PaceProfile', 'FixedPosition', 'GpxSampler', 'ProbeDiagnostics')
    source_dir = ROOT / 'app' / 'src' / 'dev' / 'dsh' / 'routelab'
    sources = [source_dir / (name + '.java') for name in (*names, 'AppPlan')]
    sources += [ROOT / 'tests' / (name + 'Test.java') for name in names]
    with tempfile.TemporaryDirectory(prefix='route-lab-tests-') as classes:
        run(tools['javac'], '-J-Duser.language=en', '-encoding', 'UTF-8',
            '--release', '8', '-classpath', json_jar, '-d', classes, *sources)
        classpath = classes + os.pathsep + str(json_jar)
        for name in names:
            run(tools['java'], '-Dfile.encoding=UTF-8', '-classpath', classpath,
                'dev.dsh.routelab.' + name + 'Test')
    run(sys.executable, '-I', ROOT / 'tests' / 'run-service-test.py', env=env)
    print('PASS: all device-free regressions (not an APK build or Android device test)')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(error.returncode) from None
