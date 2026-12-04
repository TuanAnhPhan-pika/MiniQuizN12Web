-- Identity proofs and individual answers are never part of public room stats.
CREATE TABLE IF NOT EXISTS game_result_claims (
  game_session_id VARCHAR(255) NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id VARCHAR(255) NOT NULL,
  account_user_id BIGINT,
  token_hash VARCHAR(64) NOT NULL,
  record JSONB NOT NULL,
  PRIMARY KEY (game_session_id, player_id)
);
ALTER TABLE game_result_claims ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE role_name TEXT;
BEGIN
  FOR role_name IN SELECT unnest(ARRAY['anon', 'authenticated']) LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE 'REVOKE ALL ON game_result_claims FROM ' || quote_ident(role_name);
    END IF;
  END LOOP;
END $$;
