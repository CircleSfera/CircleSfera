-- How many people joined each day, and how many of them were active one,
-- seven and thirty days later. Totals only: nothing says who they were.
CREATE TABLE "joined_days" (
    "day" DATE NOT NULL,
    "people" INTEGER NOT NULL,
    "after1" INTEGER,
    "after7" INTEGER,
    "after30" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "joined_days_pkey" PRIMARY KEY ("day")
);
