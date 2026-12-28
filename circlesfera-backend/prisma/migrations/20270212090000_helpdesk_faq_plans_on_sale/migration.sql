-- Four help articles name the plans on sale: Plus, Creator and Business
-- (scripts/plan-catalog.ts). Each text is replaced whole while it still
-- names the plans no longer sold; one the team took them out of is kept.

-- "Is CircleSfera free?"
UPDATE "helpdesk_article_texts"
SET "body" = $t$Sí. Las funciones sociales principales son gratis. Hay planes opcionales: Plus, Creator y Business. Solo puede pagar quien tiene 18 años o más. Los pagos van por Stripe y el precio se ve antes de pagar.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_free_es'
  AND "body" LIKE '%(Verified, Premium, Elite Creator y Business) y el complemento Edits Studio Pro%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Yes. The main social features are free. There are optional plans: Plus, Creator and Business. Only a person 18 or older can pay. Payments go through Stripe and the price is shown before you pay.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_free_en'
  AND "body" LIKE '%(Verified, Premium, Elite Creator and Business) and the Edits Studio Pro add-on%';

-- "How does identity verification work?"
UPDATE "helpdesk_article_texts"
SET "body" = $t$Se hace desde Ajustes con Stripe Identity. La necesitas para contratar un plan con insignia (Plus, Creator o Business): la insignia dice que eres quien dices ser. Las insignias de plan dependen de tener una suscripción activa.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_verify_es'
  AND "body" LIKE '%(Verified, Premium, Elite Creator o Business)%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$You do it from Settings with Stripe Identity. You need it to buy a plan with a badge (Plus, Creator or Business): the badge says you are who you say you are. Plan badges depend on having an active subscription.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_verify_en'
  AND "body" LIKE '%(Verified, Premium, Elite Creator or Business)%';

-- "What do the plans unlock?"
UPDATE "helpdesk_article_texts"
SET "body" = $t$Plus, Creator y Business son suscripciones opcionales que se cobran con Stripe. Dan una insignia, que exige verificar tu identidad. En Precios ves qué incluye cada una y cuánto cuesta antes de pagar.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_plans_es'
  AND "body" LIKE 'Verified, Premium, Elite Creator y Business son%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Plus, Creator and Business are optional subscriptions billed through Stripe. They give a badge, which requires verifying your identity. Pricing shows what each one includes and what it costs before you pay.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_plans_en'
  AND "body" LIKE 'Verified, Premium, Elite Creator and Business are%';

-- "How do I contact support?": the plans that include priority support.
UPDATE "helpdesk_article_texts"
SET "body" = $t$Entra en tu cuenta y escribe desde Soporte: una persona te responde en tu solicitud y al correo de tu cuenta. Atendemos todas las solicitudes; las de quienes tienen Creator o Business se responden antes.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_support_es'
  AND "body" LIKE '%quienes tienen Premium, Elite Creator o Business se responden antes%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Log in and write from Support: a person replies in your request and to the email on your account. We answer every request; those of people on Creator or Business are answered first.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_support_en'
  AND "body" LIKE '%people on Premium, Elite Creator or Business are answered first%';
