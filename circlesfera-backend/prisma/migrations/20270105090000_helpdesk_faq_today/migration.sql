-- Four help articles say what is true today. Each text is rewritten only
-- while it still says the old claim.

-- "Do I control what I see?" no longer promises that the person chooses
-- what they see: ads chosen with the Pixel or audiences are not their
-- choice (PD-084). It says the promise of BD-037 instead, and its title asks
-- that question rather than "Do I control what I see?".
UPDATE "helpdesk_article_texts"
SET "body" = $t$Sí. En Ajustes puedes cambiar las preferencias del feed, silenciar y ocultar, y apelar decisiones. Tú decides quién puede interactuar contigo, y siempre sabes por qué lo ves.$t$,
    "title" = $t$¿Sé por qué veo lo que veo?$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_control_es'
  AND "body" LIKE '%Tú eliges qué ves%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Yes. In Settings you can change your feed preferences, mute and hide, and appeal decisions. You decide who can interact with you, and you always know why you see it.$t$,
    "title" = $t$Do I know why I see what I see?$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_control_en'
  AND "body" LIKE '%You choose what you see%';

-- "Is CircleSfera free?" no longer offers tools for creators to earn money:
-- nobody is paid through CircleSfera (BD-026). It names what is sold, and
-- that only a person 18 or older pays (PD-076).
UPDATE "helpdesk_article_texts"
SET "body" = $t$Sí. Las funciones sociales principales son gratis. Hay planes opcionales (Verified, Premium, Elite Creator y Business) y el complemento Edits Studio Pro. Solo puede pagar quien tiene 18 años o más. Los pagos van por Stripe y el precio se ve antes de pagar.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_free_es'
  AND "body" LIKE '%para que los creadores ganen dinero%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Yes. The main social features are free. There are optional plans (Verified, Premium, Elite Creator and Business) and the Edits Studio Pro add-on. Only a person 18 or older can pay. Payments go through Stripe and the price is shown before you pay.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_free_en'
  AND "body" LIKE '%for creators to earn money%';

-- "How does identity verification work?" no longer says it is needed to
-- earn money (BD-026). It is needed to buy a plan with the verified badge,
-- which all four plans give (PD-076).
UPDATE "helpdesk_article_texts"
SET "body" = $t$Se hace desde Ajustes con Stripe Identity. La necesitas para contratar un plan con insignia (Verified, Premium, Elite Creator o Business): la insignia dice que eres quien dices ser. Las insignias de plan dependen de tener una suscripción activa.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_verify_es'
  AND "body" LIKE '%para ganar dinero%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$You do it from Settings with Stripe Identity. You need it to buy a plan with a badge (Verified, Premium, Elite Creator or Business): the badge says you are who you say you are. Plan badges depend on having an active subscription.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_verify_en'
  AND "body" LIKE '%to earn money%';

-- "What do the plans unlock?" names Verified with the other plans that give
-- a badge, as the plan catalog does (scripts/plan-catalog.ts).
UPDATE "helpdesk_article_texts"
SET "body" = $t$Verified, Premium, Elite Creator y Business son suscripciones opcionales que se cobran con Stripe. Dan una insignia, que exige verificar tu identidad. En Precios ves qué incluye cada una y cuánto cuesta antes de pagar.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_plans_es'
  AND "body" LIKE 'Premium, Elite Creator y Business son%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Verified, Premium, Elite Creator and Business are optional subscriptions billed through Stripe. They give a badge, which requires verifying your identity. Pricing shows what each one includes and what it costs before you pay.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_plans_en'
  AND "body" LIKE 'Premium, Elite Creator and Business are%';
