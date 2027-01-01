"""Goose Surf for stock wptrunner, by its `wptrunner.products` entry point.

Put this directory on PYTHONPATH and name the product `goose_surf`. The
WebDriver server is tools/webdriver.mjs. It serves wdspec and aamtest tests
only: every other type of test runs in the project's own runners.
"""

import os
import socket
from pathlib import Path

from wptrunner.browsers.base import WebDriverBrowser, get_timeout_multiplier
from wptrunner.executors import executor_kwargs as base_executor_kwargs
from wptrunner.executors.base import PytestExecutor
from wptrunner.products import Product

DRIVER = Path(__file__).resolve().parent.parent / 'webdriver.mjs'
SCHEMES = ('http', 'https', 'ws', 'wss')
LOOPBACK = ('localhost', '127.0.0.1')


def check_args(**kwargs):
    host = kwargs.get('webdriver_args') or []
    if '--fixture-origin' in host:
        raise ValueError('the product names the fixture origins itself')


def origins(config, native):
    """Every origin of the running WPT servers, and no other."""
    ports = [(scheme.split('-')[0], port) for scheme, listed in config.ports.items()
             if scheme.split('-')[0] in SCHEMES for port in listed]
    hosts = {'127.0.0.1'}
    for domain in (config.browser_host, *config.alternate_hosts.values()):
        if domain in LOOPBACK:
            hosts.add(domain)
        elif not native:
            # The native host resolves no other names.
            hosts |= {domain, f'*.{domain}'}
    return sorted({f'{scheme}://{host}:{port}' for scheme, port in ports for host in hosts})


def browser_kwargs(logger, test_type, run_info_data, config, **kwargs):
    return {
        'webdriver_binary': kwargs.get('webdriver_binary') or str(DRIVER),
        'webdriver_args': kwargs.get('webdriver_args') or [],
        'port': free_port(),
        'supports_pac': False,
        'config': config,
    }


def executor_kwargs(logger, test_type, test_environment, run_info_data, **kwargs):
    result = base_executor_kwargs(test_type, test_environment, run_info_data, **kwargs)
    result['capabilities'] = {}
    return result


def free_port():
    """A port for the WebDriver server, in the range the caller set aside."""
    low, high = map(int, os.environ.get('GOOSE_SURF_WEBDRIVER_PORTS', '0-0').split('-'))
    for port in range(low, high + 1):
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(('127.0.0.1', port))
            except OSError:
                continue
            return probe.getsockname()[1]
    raise OSError(f'no free port from {low} to {high}')


class GooseSurfBrowser(WebDriverBrowser):
    def __init__(self, *args, config, **kwargs):
        super().__init__(*args, **kwargs)
        self.config = config

    def make_command(self):
        command = [self.webdriver_binary, '--port', str(self.port), *self.webdriver_args]
        for origin in origins(self.config, 'native' in self.webdriver_args):
            command += ['--fixture-origin', origin]
        # The authority of the servers' own certificate, whichever it is.
        return command + ['--certificates', str(self.config.ssl_config['ca_cert_path'])]


def product():
    return Product(
        name='goose_surf',
        browser_classes={None: GooseSurfBrowser},
        check_args=check_args,
        get_browser_kwargs=browser_kwargs,
        get_executor_kwargs=executor_kwargs,
        env_options={'server_host': '127.0.0.1', 'bind_address': True},
        get_env_extras=lambda **kwargs: [],
        get_timeout_multiplier=get_timeout_multiplier,
        executor_classes={'wdspec': PytestExecutor, 'aamtest': PytestExecutor},
    )
