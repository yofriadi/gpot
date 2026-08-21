-- Enforce invariants the CHECK constraints cannot express across rows.

-- Source links must always carry a status.
CREATE TRIGGER IF NOT EXISTS links_source_status_required_insert
BEFORE INSERT ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;

CREATE TRIGGER IF NOT EXISTS links_source_status_required_update
BEFORE UPDATE ON links
WHEN NEW.type = 'source' AND NEW.status IS NULL
BEGIN
  SELECT RAISE(ABORT, 'source links require a status');
END;

-- A gp_share's source reference must point at a source link (and not itself).
CREATE TRIGGER IF NOT EXISTS links_source_ref_type_insert
BEFORE INSERT ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  SELECT type FROM links WHERE id = NEW.source_link_id
) IS NOT 'source'
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;

CREATE TRIGGER IF NOT EXISTS links_source_ref_type_update
BEFORE UPDATE ON links
WHEN NEW.source_link_id IS NOT NULL AND (
  NEW.source_link_id = NEW.id OR
  (SELECT type FROM links WHERE id = NEW.source_link_id) IS NOT 'source'
)
BEGIN
  SELECT RAISE(ABORT, 'source_link_id must reference a source link');
END;

-- A link must not change its type (would invalidate references and status).
CREATE TRIGGER IF NOT EXISTS links_type_immutable
BEFORE UPDATE ON links
WHEN NEW.type <> OLD.type
BEGIN
  SELECT RAISE(ABORT, 'link type is immutable');
END;

-- Assignments may only target gp_share links and customer users.
CREATE TRIGGER IF NOT EXISTS user_links_target_check_insert
BEFORE INSERT ON user_links
WHEN (SELECT type FROM links WHERE id = NEW.link_id) IS NOT 'gp_share'
   OR (SELECT role FROM users WHERE id = NEW.user_id) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'only gp_share links can be assigned to customers');
END;

-- A source link's owning customer must actually be a customer (not the admin).
CREATE TRIGGER IF NOT EXISTS links_customer_role_insert
BEFORE INSERT ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;

CREATE TRIGGER IF NOT EXISTS links_customer_role_update
BEFORE UPDATE ON links
WHEN NEW.customer_id IS NOT NULL AND (
  SELECT role FROM users WHERE id = NEW.customer_id
) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'customer_id must reference a customer');
END;

-- user_links UPDATE must obey the same invariants as INSERT.
CREATE TRIGGER IF NOT EXISTS user_links_target_check_update
BEFORE UPDATE OF user_id, link_id ON user_links
WHEN (SELECT type FROM links WHERE id = NEW.link_id) IS NOT 'gp_share'
   OR (SELECT role FROM users WHERE id = NEW.user_id) IS NOT 'customer'
BEGIN
  SELECT RAISE(ABORT, 'only gp_share links can be assigned to customers');
END;

-- users.role is immutable: the seeded admin is the only admin and role
-- changes would silently invalidate assignments and source ownership.
CREATE TRIGGER IF NOT EXISTS users_role_immutable
BEFORE UPDATE OF role ON users
WHEN NEW.role <> OLD.role
BEGIN
  SELECT RAISE(ABORT, 'user role is immutable');
END;
