"""IT equipment an EPIK8s import kept in the beamline's own workspace is no longer shared with every workspace

The EPIK8s import flagged every converter, server and console it made (and their ports) as shared with every
workspace, also when the beamline was its own IT workspace: nobody else reached them there, and they appeared in
every other facility's searches and counts (ELI's Ask counted BTF's and SPARC's serial converters). The import now
shares them only when they are kept in a separate IT workspace (services/epik8s_import._it_shared). This takes the
flag off the ones made before, where it is safe:

* made by the EPIK8s import (uid `epik8s-…`, source EPIK8s), in a workspace whose every EPIK8s import keeps its IT
  equipment there (no `it_workspace`, or its own);
* not linked by a relation to a record of another workspace, and no ticket of another workspace is about it.

Revision ID: 4a7d2c9e1b35
Revises: 3f8c1d7a9e20
"""
import sqlalchemy as sa
from alembic import op

revision = "4a7d2c9e1b35"
down_revision = "3f8c1d7a9e20"
branch_labels = None
depends_on = None

UNSHARE = """
UPDATE assets a SET is_global = false
 WHERE a.is_global
   AND a.uid LIKE 'epik8s-%'
   AND lower(coalesce(a.attributes->>'argus_source', '')) = 'epik8s'
   AND EXISTS (SELECT 1 FROM import_configs c WHERE c.workspace_id = a.workspace_id AND c.source = 'epik8s')
   AND NOT EXISTS (SELECT 1 FROM import_configs c
                    WHERE c.workspace_id = a.workspace_id AND c.source = 'epik8s'
                      AND coalesce(c.params->>'it_workspace', '') NOT IN ('', a.workspace_id))
   AND NOT EXISTS (SELECT 1 FROM relations r JOIN assets o
                      ON o.uid = CASE WHEN r.from_asset_uid = a.uid THEN r.to_asset_uid ELSE r.from_asset_uid END
                    WHERE (r.from_asset_uid = a.uid OR r.to_asset_uid = a.uid)
                      AND (o.workspace_id <> a.workspace_id OR r.workspace_id <> a.workspace_id))
   AND NOT EXISTS (SELECT 1 FROM issues i WHERE i.asset_uid = a.uid AND i.workspace_id <> a.workspace_id)
"""


def upgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if not {"assets", "import_configs", "relations", "issues"} <= tables:
        return
    bind.execute(sa.text(UNSHARE))


def downgrade() -> None:
    # Which records were shared before is not kept: share one again from its page if it must be.
    pass
