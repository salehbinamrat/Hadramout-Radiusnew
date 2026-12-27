-- A delayed Interim or a duplicate Stop must not move the recorded update
-- past the original Stop or turn a local cleanup into a NAS confirmation.
-- The first Stop and the existing cumulative counter policy are unchanged.
CREATE TRIGGER IF NOT EXISTS hadramout_radacct_closed_evidence
BEFORE UPDATE ON radacct FOR EACH ROW
SET NEW.acctupdatetime = IF(OLD.acctuniqueid = NEW.acctuniqueid AND OLD.acctstoptime IS NOT NULL,
      OLD.acctupdatetime, NEW.acctupdatetime),
    NEW.acctinterval = IF(OLD.acctuniqueid = NEW.acctuniqueid AND OLD.acctstoptime IS NOT NULL,
      OLD.acctinterval, NEW.acctinterval),
    NEW.acctterminatecause = IF(OLD.acctuniqueid = NEW.acctuniqueid AND OLD.acctstoptime IS NOT NULL,
      OLD.acctterminatecause, NEW.acctterminatecause);
