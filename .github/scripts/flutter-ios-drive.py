"""Run the Flutter integration tests on an iOS simulator.

Flutter starts the app and the reader of its log at the same time, and learns from the log where the app's VM service listens. If the app is faster, Flutter
waits for ever, although the app runs: that happened in 38 of 94 starts between 2026-11-11 and 2026-12-25. So the service gets a fixed port, and after a stall
the tests connect to the app that already runs. Only an app that does not answer is started again.
"""
import os
import selectors
import signal
import socket
import subprocess
import sys
import time
import urllib.request

WAITING = b'Waiting for VM Service port to be available'
CONNECTED = b'VM Service URL on device:'


def stop_group(process):
    if process.poll() is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()


def run_once(command, vm_timeout, attempt_timeout):
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ)
    started = time.monotonic()
    waiting_since = None
    connected = False
    tail = b''
    try:
        while True:
            for key, _ in selector.select(timeout=0.1):
                chunk = os.read(key.fd, 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                    continue
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
                tail = (tail + chunk)[-8192:]
                if CONNECTED in tail:
                    connected = True
                    waiting_since = None
                elif WAITING in tail and not connected and waiting_since is None:
                    waiting_since = time.monotonic()
            now = time.monotonic()
            code = process.poll()
            if code is not None and not selector.get_map():
                return code
            if code is None and vm_timeout is not None and waiting_since is not None and now - waiting_since >= vm_timeout:
                stop_group(process)
                return None
            if now - started >= attempt_timeout:
                stop_group(process)
                return 124
    finally:
        selector.close()
        process.stdout.close()
        stop_group(process)


def answers(service):
    """Whether a VM service listens at this address."""
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(service + 'getVersion', timeout=10) as response:
            return b'"Version"' in response.read()
    except (OSError, ValueError):
        return False


def run_with_retry(command, reset, connect=None, service=None, vm_timeout=30, attempt_timeout=900, attempts=3):
    for attempt in range(1, attempts + 1):
        print(f'Flutter iOS integration attempt {attempt}/{attempts}', flush=True)
        result = run_once(command, vm_timeout, attempt_timeout)
        if result is not None:
            return result
        if connect and answers(service):
            print('Flutter VM service discovery stalled; connecting to the app, which runs.', flush=True)
            result = run_once(connect, None, attempt_timeout)
            return 124 if result is None else result
        print('Flutter VM service discovery stalled; stopping the simulator app.', flush=True)
        reset()
    print('Flutter VM service discovery did not succeed within the retry limit.', file=sys.stderr, flush=True)
    return 124


def main():
    if len(sys.argv) != 2 or not sys.argv[1]:
        raise SystemExit('Usage: flutter-ios-drive.py SIMULATOR_ID')
    simulator = sys.argv[1]
    # The simulator uses the network of the Mac, so a port that is free here is free there.
    with socket.create_server(('127.0.0.1', 0)) as free:
        port = free.getsockname()[1]
    service = f'http://127.0.0.1:{port}/'
    drive = ['flutter', 'drive', '--verbose', '--no-dds', '--driver=test_driver/integration_test.dart',
             '--target=integration_test/renderer_device_test.dart', '-d', simulator]
    command = [*drive, f'--host-vmservice-port={port}', '--disable-service-auth-codes']
    connect = [*drive, f'--use-existing-app={service}']

    def reset():
        subprocess.run(['xcrun', 'simctl', 'terminate', simulator, 'com.example.adapterDeviceTest'],
                       check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    raise SystemExit(run_with_retry(command, reset, connect, service))


if __name__ == '__main__':
    main()
