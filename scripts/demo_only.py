"""Used by the demo tools: stop before a server that holds real records is changed. See docs/real-and-demo.md."""
import json
import urllib.error
import urllib.request


def refuse_real(base):
    try:
        with urllib.request.urlopen(base + '/api/public/environment', timeout=30) as response:
            environment = json.load(response)['environment']
    except urllib.error.HTTPError as error:
        if error.code in (401, 404):
            return  # a release from before the mark
        raise SystemExit(f'{base} cannot say whether it holds real records (HTTP {error.code}). Nothing was changed.') from None
    except (OSError, ValueError, KeyError, TypeError):
        raise SystemExit(f'No usable answer from {base}. Start the backend first. Nothing was changed.') from None
    if environment != 'demo':
        raise SystemExit(f'{base} holds real records. Demo tools must not be used there. Nothing was changed.')
