ALTER TABLE langgraph.value_nodes
  ADD CONSTRAINT value_nodes_kind_check CHECK (kind IN ('serialized', 'message', 'seq'));
