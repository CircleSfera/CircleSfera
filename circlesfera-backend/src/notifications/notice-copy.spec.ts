import { describe, expect, it } from 'vitest';
import {
  type Notice,
  renderChatPush,
  renderDigest,
  renderNotice,
} from './notice-copy.js';

const day = new Date('2026-11-03T12:00:00Z');

// One notice of every kind, with the fields each one needs.
const EVERY_NOTICE: Notice[] = [
  { key: 'company_verified' },
  { key: 'company_rejected', reason: 'DOCUMENTS_UNREADABLE', note: null },
  { key: 'ad_campaign_approved', campaign: 'Rebajas' },
  {
    key: 'ad_rejected',
    ad: 'Zapatos',
    rule: 'MISLEADING',
    reason: 'It says free and it is not',
    campaignRejected: false,
  },
  {
    key: 'ad_access_withdrawn',
    reason: 'FRAUD',
    explanation: 'Three cards that were stolen',
  },
  { key: 'ad_access_restored' },
  { key: 'post_liked' },
  { key: 'comment_liked' },
  { key: 'post_commented' },
  { key: 'comment_replied' },
  { key: 'mentioned_in_comment' },
  { key: 'mentioned_in_post' },
  { key: 'tagged_in_post' },
  { key: 'tag_pending' },
  { key: 'collab_invited' },
  { key: 'collab_accepted' },
  { key: 'mentioned_in_story' },
  { key: 'countdown_ended', title: 'Fiesta' },
  { key: 'followed' },
  { key: 'follow_requested' },
  { key: 'follow_accepted' },
  { key: 'likes_aggregated', name: 'ana', target: 'post' },
  { key: 'content_moderated', contentType: 'POST', status: 'removed' },
  { key: 'report_updated', reportType: 'USER', status: 'REVIEWING' },
  { key: 'appeal_decided', outcome: 'APPROVED' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'REVIEW' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'PAY_AGAIN' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'OVER' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'NO_ACCESS' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'PROMOTE_AGAIN' },
  { key: 'appeal_decided', outcome: 'APPROVED', adNext: 'PROMOTE_REFUNDED' },
  { key: 'account_suspended', until: day },
  { key: 'account_warned' },
  { key: 'live_host_warned', reason: 'Showing a phone number' },
  { key: 'bot_labeled' },
  { key: 'second_step_reset', endsAt: new Date('2027-01-05T10:00:00Z') },
  { key: 'promotion_approved' },
  { key: 'promotion_not_shown', reason: 'POST_NOT_FOUND' as never },
  { key: 'promotion_not_shown', reason: 'STORY_NOT_FOUND' as never },
  { key: 'promotion_rejected', rule: 'MISLEADING', reason: 'No such discount' },
  { key: 'profile_warning', rule: 'SPAM', expires: day },
  {
    key: 'profile_strike',
    rule: 'HARASSMENT',
    expires: day,
    count: 1,
    max: 3,
    consequence: 'NONE',
  },
  { key: 'profile_banned' },
  { key: 'profile_suspended_activity', until: day },
  { key: 'profile_suspended_cause', until: day, cause: 'HARASSMENT' },
  { key: 'profile_suspended_cause', until: day, cause: 'COMPROMISED' },
  { key: 'profile_restricted', by: 'automated', hours: 72, days: 7 },
  { key: 'support_answered', subject: 'I was charged twice' },
  { key: 'live_started' },
  { key: 'live_starting_soon', title: 'Ensayo abierto' },
  { key: 'scheduled_live_started', title: 'Ensayo abierto' },
];

describe('renderNotice', () => {
  it.each(EVERY_NOTICE.map((n) => [n.key, n] as const))(
    '%s exists in both languages and they differ',
    (_key, notice) => {
      const en = renderNotice('en', notice);
      const es = renderNotice('es', notice);
      expect(en.length).toBeGreaterThan(5);
      expect(es.length).toBeGreaterThan(5);
      expect(es).not.toBe(en);
    },
  );

  it.each([
    'STORY_NOT_FOUND',
    'PROMOTION_CONTENT_NOT_PUBLIC',
    'CONTENT_UNDER_REVIEW',
  ])(
    'speaks of the story, not of a post, when a promoted one is not shown: %s',
    (reason) => {
      const notice = {
        key: 'promotion_not_shown',
        reason: reason as never,
        ofStory: true,
      } as const;
      expect(renderNotice('en', notice)).toContain('the story');
      expect(renderNotice('en', notice)).not.toContain('post');
      expect(renderNotice('es', notice)).toContain('la historia');
      expect(renderNotice('es', notice)).not.toContain('publicación');
    },
  );

  it.each(['PAYMENT_DISPUTED', 'PROFILE_SUSPENDED'] as const)(
    'says of a promoted story the same as of a post: %s',
    (reason) => {
      const notice = { key: 'promotion_not_shown', reason } as const;
      expect(renderNotice('en', { ...notice, ofStory: true })).toBe(
        renderNotice('en', notice),
      );
    },
  );

  it('says of a suspended Profile when its campaign is shown again, and what cancelling gives back', () => {
    const notice = {
      key: 'promotion_not_shown',
      reason: 'PROFILE_SUSPENDED',
    } as const;
    expect(renderNotice('en', notice)).toMatch(
      /the profile is suspended\. It will be shown again when the suspension ends, if .* cancel .* goes back to you/,
    );
    expect(renderNotice('es', notice)).toMatch(
      /el perfil está suspendido\. Volverá a mostrarse cuando acabe la suspensión, si .* cancelas .* te devolvemos/,
    );
  });

  it('names the scheduled live a reminder is for, in each language', () => {
    const soon = { key: 'live_starting_soon', title: 'Ensayo' } as const;
    expect(renderNotice('en', soon)).toBe('is going live soon: "Ensayo"');
    expect(renderNotice('es', soon)).toBe(
      'va a empezar un directo en breve: «Ensayo»',
    );
    const started = { key: 'scheduled_live_started', title: 'Ensayo' } as const;
    expect(renderNotice('en', started)).toBe(
      'started the live you asked to be reminded of: "Ensayo"',
    );
    expect(renderNotice('es', started)).toBe(
      'ha empezado el directo del que pediste que te avisáramos: «Ensayo»',
    );
  });

  it('formats dates for each language', () => {
    const until = { key: 'account_suspended', until: day } as const;
    expect(renderNotice('en', until)).toContain('3 November 2026');
    expect(renderNotice('es', until)).toContain('3 de noviembre de 2026');
  });

  it('tells a suspended Profile its cause and that it can appeal, and a compromised one that it is not a sanction', () => {
    const sanction = renderNotice('en', {
      key: 'profile_suspended_cause',
      until: day,
      cause: 'SCAM',
    });
    expect(sanction).toContain('for a scam or fraud');
    expect(sanction).toContain('3 November 2026');
    expect(sanction).toContain('You can appeal');

    for (const locale of ['en', 'es'] as const) {
      const protection = renderNotice(locale, {
        key: 'profile_suspended_cause',
        until: day,
        cause: 'COMPROMISED',
      });
      expect(protection).not.toMatch(/appeal|apelar/);
      expect(protection).toMatch(/not a sanction|no una sanción/);
    }
  });

  it('adds staff notes and reasons only when there are any', () => {
    expect(
      renderNotice('es', {
        key: 'appeal_decided',
        outcome: 'REJECTED',
        notes: ' Spam ',
      }),
    ).toBe(
      'Hemos revisado tu apelación y la decisión se mantiene. Notas: Spam. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    );
    expect(
      renderNotice('en', {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No such discount',
      }),
    ).toBe(
      'We rejected the ad of your post: it is misleading. No such discount. You can appeal this decision once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
    );
    // Money back is told only when it came back.
    expect(
      renderNotice('es', {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No existe ese descuento',
        refunded: true,
      }),
    ).toBe(
      'Hemos rechazado el anuncio de tu publicación: es engañoso. No existe ese descuento. Te devolvemos lo que no se haya gastado. Puedes apelar esta decisión una vez, en los seis meses siguientes. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    );
    expect(
      renderNotice('en', {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No such discount',
        refunded: true,
      }),
    ).toBe(
      'We rejected the ad of your post: it is misleading. No such discount. What was not spent is refunded. You can appeal this decision once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
    );
    // Held by another try: on its way, not said to be made.
    expect(
      renderNotice('en', {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No such discount',
        refunded: false,
        refundUnderWay: true,
      }),
    ).toBe(
      'We rejected the ad of your post: it is misleading. No such discount. What was not spent is being refunded. You can appeal this decision once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
    );
    expect(
      renderNotice('es', {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No existe ese descuento',
        refunded: false,
        refundUnderWay: true,
      }),
    ).toBe(
      'Hemos rechazado el anuncio de tu publicación: es engañoso. No existe ese descuento. Te estamos devolviendo lo que no se haya gastado. Puedes apelar esta decisión una vez, en los seis meses siguientes. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    );
  });

  it('says that whoever paid for a promotion has to be 18 or older, and what comes back', () => {
    const notice = {
      key: 'promotion_rejected',
      rule: 'BUYER_UNDER_18',
      reason: 'Your document says so',
      refunded: true,
    } as const;
    expect(renderNotice('en', notice)).toMatch(
      /^We rejected the ad of your post: only people aged 18 or older can pay for a promotion\. Your document says so\. What was not spent is refunded\. You can appeal/,
    );
    expect(renderNotice('es', notice)).toMatch(
      /^Hemos rechazado el anuncio de tu publicación: solo puede pagar una promoción quien tiene 18 años o más\. Your document says so\. Te devolvemos lo que no se haya gastado\. Puedes apelar/,
    );
  });

  it('says that a rejected ad was of a story when it was', () => {
    const notice = {
      key: 'promotion_rejected',
      rule: 'MISLEADING',
      reason: 'No such discount',
      ofStory: true,
    } as const;
    expect(renderNotice('en', notice)).toMatch(
      /^We rejected the ad of your story: it is misleading\. No such discount\. You can appeal/,
    );
    expect(renderNotice('es', notice)).toMatch(
      /^Hemos rechazado el anuncio de tu historia: es engañoso\. No such discount\. Puedes apelar/,
    );
  });

  it('every decision that can be appealed names the six months and the other ways to seek redress', () => {
    const until = new Date('2026-11-01T00:00:00.000Z');
    const expires = new Date('2027-01-01T00:00:00.000Z');
    const decisions = [
      { key: 'content_moderated', contentType: 'POST', status: 'removed' },
      { key: 'account_suspended', until, reason: 'Spam' },
      { key: 'bot_labeled' },
      {
        key: 'promotion_rejected',
        rule: 'MISLEADING',
        reason: 'No such discount',
      },
      { key: 'profile_warning', rule: 'SPAM', expires },
      {
        key: 'profile_strike',
        rule: 'SPAM',
        expires,
        count: 1,
        max: 3,
        consequence: 'NONE',
      },
      { key: 'profile_banned' },
      { key: 'profile_suspended_activity', until },
      { key: 'profile_suspended_cause', until, cause: 'SCAM' },
      { key: 'profile_restricted', by: 'staff', hours: 24, days: 7 },
    ] as const;
    for (const notice of decisions) {
      expect(renderNotice('en', notice)).toContain(
        'You can appeal this decision once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
      );
      expect(renderNotice('es', notice)).toContain(
        'Puedes apelar esta decisión una vez, en los seis meses siguientes. También puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
      );
    }
    // Restored content and a Profile paused to protect it are not decisions
    // against the person.
    expect(
      renderNotice('en', {
        key: 'content_moderated',
        contentType: 'POST',
        status: 'restored',
      }),
    ).toBe('Moderation restored your post.');
    expect(
      renderNotice('es', {
        key: 'report_updated',
        reportType: 'LIVE',
        status: 'RESOLVED',
      }),
    ).toContain('Tu denuncia sobre un directo');
    expect(
      renderNotice('en', {
        key: 'profile_suspended_cause',
        until,
        cause: 'COMPROMISED',
      }),
    ).not.toContain('appeal');
    // An approved appeal needs no other way.
    expect(
      renderNotice('en', { key: 'appeal_decided', outcome: 'APPROVED' }),
    ).toBe('Your appeal was approved.');
  });

  it('says why staff removed content: their note, else the reason the removal email gives', () => {
    expect(
      renderNotice('en', {
        key: 'content_moderated',
        contentType: 'POST',
        status: 'removed',
        note: ' Spam ',
      }),
    ).toBe(
      'Moderation removed your post. Reason: Spam. You can appeal this decision once, within six months. You can also turn to a certified out-of-court dispute settlement body or to the courts.',
    );
    expect(
      renderNotice('es', {
        key: 'content_moderated',
        contentType: 'STORY',
        status: 'removed',
        note: '  ',
      }),
    ).toBe(
      'Moderación ha retirado tu historia. Motivo: Incumplimiento de las normas de la comunidad. Puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    );
    expect(
      renderNotice('en', {
        key: 'content_moderated',
        contentType: 'COMMENT',
        status: 'removed',
      }),
    ).toContain('Reason: Violation of the community guidelines.');
    // An automated removal shows no assessment, and a note on any other
    // decision is shown as a note.
    expect(
      renderNotice('en', {
        key: 'content_moderated',
        contentType: 'POST',
        status: 'removed',
        automated: true,
      }),
    ).not.toContain('Reason');
    expect(
      renderNotice('es', {
        key: 'content_moderated',
        contentType: 'POST',
        status: 'restored',
        note: 'Revisado',
      }),
    ).toBe('Moderación ha restaurado tu publicación. Nota: Revisado');
  });

  it('names what was moderated or reported in each language', () => {
    expect(
      renderNotice('es', {
        key: 'content_moderated',
        contentType: 'COMMENT',
        status: 'hidden',
        automated: true,
      }),
    ).toBe(
      // A comment cannot be appealed yet: only the other ways are named.
      'La moderación automática ha ocultado tu comentario. Puedes acudir a un órgano certificado de resolución extrajudicial de litigios o a los tribunales.',
    );
    expect(
      renderNotice('es', {
        key: 'report_updated',
        reportType: 'STORY',
        status: 'REJECTED',
      }),
    ).toBe('Tu denuncia sobre una historia ahora está desestimada.');
    expect(
      renderNotice('en', {
        key: 'report_updated',
        reportType: 'MESSAGE',
        status: 'ODD',
      }),
    ).toBe('Your report about a message is now odd.');
  });

  it('describes each strike consequence', () => {
    const base = {
      key: 'profile_strike',
      rule: 'SCAM',
      expires: day,
      count: 2,
      max: 3,
    } as const;
    expect(
      renderNotice('en', {
        ...base,
        consequence: 'SUSPENDED',
        suspendedUntil: day,
      }),
    ).toContain('suspended until 3 November 2026');
    expect(
      renderNotice('es', { ...base, count: 3, consequence: 'BANNED' }),
    ).toContain('Este perfil queda bloqueado');
    expect(renderNotice('es', { ...base, consequence: 'NONE' })).toContain(
      'estafa',
    );
  });

  it('explains staff restrictions with their length', () => {
    expect(
      renderNotice('en', {
        key: 'profile_restricted',
        by: 'staff',
        hours: 72,
        days: 7,
      }),
    ).toContain('for 7 days');
  });
});

describe('renderDigest', () => {
  it.each([
    ['en', 1, 'You have 1 new interaction on your posts.'],
    ['en', 4, 'You have 4 new interactions on your posts.'],
    ['es', 1, 'Tienes 1 interacción nueva en tus publicaciones.'],
    ['es', 4, 'Tienes 4 interacciones nuevas en tus publicaciones.'],
  ] as const)('%s with %i', (locale, count, body) => {
    expect(renderDigest(locale, count).body).toBe(body);
  });
});

describe('aggregated likes', () => {
  it('aggregated likes never show a blank sender name', () => {
    const notice: Notice = {
      key: 'likes_aggregated',
      name: '',
      target: 'post',
    };

    expect(renderNotice('en', notice)).toBe('Several people liked your post');
    expect(renderNotice('es', notice)).toBe(
      'A varias personas les ha gustado tu publicación',
    );
    expect(
      renderNotice('es', {
        key: 'likes_aggregated',
        name: 'ana',
        target: 'comment',
      }),
    ).toBe('A ana y a otras personas les ha gustado tu comentario');
  });
});

describe('a countdown that ended', () => {
  it('is named in each language', () => {
    const notice: Notice = { key: 'countdown_ended', title: 'Fiesta' };
    expect(renderNotice('en', notice)).toBe('countdown “Fiesta” has ended');
    expect(renderNotice('es', notice)).toBe(
      'la cuenta atrás «Fiesta» ha terminado',
    );
  });

  it('tells a person someone is worried about them, with where to find help in their language', () => {
    const en = renderNotice('en', { key: 'support_resources' });
    const es = renderNotice('es', { key: 'support_resources' });
    expect(en).toContain('112');
    expect(en).toContain('findahelpline.com');
    expect(es).toContain('024');
    expect(es).toContain('112');
    // It never names who reported, and it is not a sanction.
    expect(`${en} ${es}`).not.toMatch(/report|denunci|appeal|apela/i);
  });
});

describe('renderChatPush', () => {
  it('names the sender in the language of the recipient, and never the message', () => {
    expect(renderChatPush('es', 'alice')).toEqual({
      title: 'Nuevo mensaje',
      body: '@alice te ha enviado un mensaje',
    });
    expect(renderChatPush('en', 'alice')).toEqual({
      title: 'New message',
      body: '@alice sent you a message',
    });
  });

  it('says only that there is a message when the sender has no handle', () => {
    expect(renderChatPush('es', null).body).toBe('Tienes un mensaje nuevo');
    expect(renderChatPush('en', undefined).body).toBe('You have a new message');
  });
});

describe('company verification notices', () => {
  it('say the outcome, the reason and the note, and where to apply again, in each language', () => {
    expect(renderNotice('en', { key: 'company_verified' })).toContain(
      '"Verified company" while it has the Business plan',
    );
    expect(renderNotice('es', { key: 'company_verified' })).toContain(
      '«Empresa verificada» mientras tenga el plan Business',
    );
    const rejected = {
      key: 'company_rejected' as const,
      reason: 'NAME_NOT_IDENTITY' as const,
      note: 'Use the 036 with your full name.',
    };
    expect(renderNotice('en', rejected)).toBe(
      'Your company verification was not approved. The name on the documents does not match your verified identity. Use the 036 with your full name. You can apply again from Settings.',
    );
    expect(
      renderNotice('es', { ...rejected, reason: 'OTHER', note: null }),
    ).toBe(
      'Tu verificación de empresa no se ha aprobado. No se pudo aprobar. Puedes volver a solicitarla desde Ajustes.',
    );
  });

  it('says why somebody can no longer advertise, what is given back and how to appeal', () => {
    const notice = {
      key: 'ad_access_withdrawn' as const,
      reason: 'PAYMENT_TAKEN_BACK' as const,
      explanation: 'El pago del 3 de marzo',
    };
    const es = renderNotice('es', notice);
    expect(es).toContain(
      'Ya no puedes anunciarte en CircleSfera: tu banco revirtió un pago de publicidad. El pago del 3 de marzo. Las campañas que habías pagado han terminado y te devolveremos lo que no hayan gastado. Tus borradores siguen ahí, pero no se pueden pagar.',
    );
    expect(es).toMatch(/apel|reclam/i);
    expect(renderNotice('en', notice)).toContain('took back');
  });

  it('says when a second step is taken off by the clock its email uses', () => {
    // The next day there already, when it is still this one in UTC.
    const notice: Notice = {
      key: 'second_step_reset',
      endsAt: new Date('2027-07-05T22:30:00Z'),
    };
    expect(renderNotice('en', notice)).toMatch(/6 July.*00:30 \(Madrid time\)/);
    expect(renderNotice('es', notice)).toMatch(
      /6 de julio.*0:30 \(hora de Madrid\)/,
    );
  });

  it('says that the passkeys go too, and who stops it once support went on', () => {
    const notice = {
      key: 'second_step_reset' as const,
      endsAt: new Date('2027-07-05T10:00:00Z'),
      removesPasskeys: true,
    };
    expect(renderNotice('es', notice)).toMatch(
      /quitarán las passkeys.*detenlo ahora en Ajustes/,
    );
    expect(renderNotice('en', notice)).toMatch(
      /passkeys of this sign-in removed.*stop it now in Settings/,
    );
    const decided = { ...notice, afterObjection: true };
    expect(renderNotice('es', decided)).toMatch(/cambia tu contraseña/);
    expect(renderNotice('es', decided)).not.toMatch(/Ajustes/);
    expect(renderNotice('en', decided)).toMatch(/change your password/);
    expect(renderNotice('en', decided)).not.toMatch(/Settings/);
  });

  it('says which rule a rejected ad breaks, why, and how to appeal', () => {
    const rejected = {
      key: 'ad_rejected' as const,
      ad: 'Zapatos',
      rule: 'MISLEADING' as const,
      reason: 'Dice «gratis» y cuesta 20 €',
      campaignRejected: true,
    };
    const es = renderNotice('es', rejected);
    expect(es).toContain(
      'Hemos rechazado tu anuncio «Zapatos»: es engañoso. Dice «gratis» y cuesta 20 €. No se ha aprobado ningún anuncio de su campaña, así que no se mostrará.',
    );
    expect(es).toBe(
      `${renderNotice('es', { ...rejected, campaignRejected: false }).replace(
        'cuesta 20 €.',
        'cuesta 20 €. No se ha aprobado ningún anuncio de su campaña, así que no se mostrará.',
      )}`,
    );
    expect(es).toMatch(/apel|reclam/i);
    expect(renderNotice('en', rejected)).toContain('it is misleading');
  });
});
