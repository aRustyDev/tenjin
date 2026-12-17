-- Private local transport projection. Existing receipts have no assigned scope.
ALTER TABLE hook_receipts ADD COLUMN transport_scope TEXT;
ALTER TABLE hook_receipts ADD COLUMN transport_epoch INTEGER NOT NULL DEFAULT 0 CHECK (transport_epoch >= 0);
