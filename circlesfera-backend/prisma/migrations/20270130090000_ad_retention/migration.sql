-- Whether ads make people leave: who is shown them and who is not, and
-- whether each came back a month later. A new table and one switch, off:
-- additive, the image before this one never reads them.

-- CreateTable
CREATE TABLE "ad_retention" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "withheld" BOOLEAN NOT NULL,
    "percentage" INTEGER NOT NULL,
    "startedOn" DATE NOT NULL,
    "cameBack" BOOLEAN,
    "endedOn" DATE,

    CONSTRAINT "ad_retention_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ad_retention_userId_key" ON "ad_retention"("userId");

-- CreateIndex
CREATE INDEX "ad_retention_endedOn_startedOn_idx" ON "ad_retention"("endedOn", "startedOn");

-- AddForeignKey
ALTER TABLE "ad_retention" ADD CONSTRAINT "ad_retention_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The switch staff turn on, off until then.
INSERT INTO "feature_flags" ("id", "key", "name", "description", "isEnabled", "percentage", "updatedAt")
VALUES (
    gen_random_uuid()::text,
    'ads_withheld',
    'Personas sin anuncios',
    'Porcentaje de personas a las que no se enseña nada pagado, para comparar cuántas vuelven al cabo de un mes. Entra gente nueva durante 90 días. La prueba termina la noche en que está apagado o ha cambiado el porcentaje; con 0 no entra nadie y se sigue contando a quien ya estaba.',
    false,
    10,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
