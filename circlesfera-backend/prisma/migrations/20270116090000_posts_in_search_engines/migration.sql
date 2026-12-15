-- Whether search engines may list a Profile's public posts (PD-095, amended):
-- on by default, read only for a Creator or Business Profile of an adult.
-- A constant default on PostgreSQL 11 and later: no rewrite of the table.
ALTER TABLE "profiles" ADD COLUMN "postsInSearchEngines" BOOLEAN NOT NULL DEFAULT true;
