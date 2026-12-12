-- "How do I contact support?" names the plans that are answered first.
-- Support answers first a requester on a plan that includes priority
-- support (PlanServiceLevel in src/helpdesk-host/circlesfera-helpdesk-host.ts):
-- Premium, Elite Creator and Business (scripts/plan-catalog.ts). Verified and
-- the Edits Studio Pro add-on are paid plans without it. Each text is
-- rewritten only while it still says "a paid plan".
UPDATE "helpdesk_article_texts"
SET "body" = $t$Entra en tu cuenta y escribe desde Soporte: una persona te responde en tu solicitud y al correo de tu cuenta. Atendemos todas las solicitudes; las de quienes tienen Premium, Elite Creator o Business se responden antes.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_support_es'
  AND "body" LIKE '%un plan de pago se responden antes%';

UPDATE "helpdesk_article_texts"
SET "body" = $t$Log in and write from Support: a person replies in your request and to the email on your account. We answer every request; those of people on Premium, Elite Creator or Business are answered first.$t$,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = 'hda_faq_support_en'
  AND "body" LIKE '%on a paid plan are answered first%';
