"""Further names for the sites (hosts.aliases) get Ingresses and certificates of their own."""
from pathlib import Path
import subprocess
import unittest

CHART = Path(__file__).resolve().parents[1] / "argus-knowledge-hub"


def render(*args):
    return subprocess.run(["helm", "template", "test", str(CHART), "-s", "templates/ingress.yaml", *args],
                          text=True, capture_output=True)


class IngressAliasTests(unittest.TestCase):
    def test_no_aliases_no_further_ingress(self):
        result = render()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("-alias", result.stdout)

    def test_production_serves_the_infn_domain_beside_the_old_names(self):
        result = render("-f", str(CHART / "values-production.yaml"))
        self.assertEqual(result.returncode, 0, result.stderr)
        out = result.stdout
        for old in ["argus-hub.90.147.174.30.myip.cloud.infn.it", "argus-hub-api.90.147.174.30.myip.cloud.infn.it"]:
            self.assertIn(f'- host: "{old}"', out)
        self.assertIn('hosts: ["argus.infn.it", "hub.argus.infn.it"]\n      secretName: argus-web-alias-tls', out)
        self.assertIn('hosts: ["api.argus.infn.it"]\n      secretName: argus-api-alias-tls', out)
        # The API's further name keeps its upload and streaming settings.
        api_alias = out.split("name: argus-api-alias")[1].split("---")[0]
        self.assertIn('proxy-buffering: "off"', api_alias)
        self.assertIn("name: argus-api\n", api_alias)


if __name__ == "__main__":
    unittest.main()
