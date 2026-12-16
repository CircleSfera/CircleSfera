-- Whether search engines may list a Profile's public posts: on by default,
-- read only for a Creator or Business Profile of someone 18 or older.
-- A constant default on PostgreSQL 11 and later: no rewrite of the table.
ALTER TABLE "profiles" ADD COLUMN "postsInSearchEngines" BOOLEAN NOT NULL DEFAULT true;
