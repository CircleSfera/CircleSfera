import { type FormEvent, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useHideAdvertiser } from '../../hooks/useHideAdvertiser';
import { useSetAside } from '../../hooks/useSetAside';
import type { Post } from '../../types';
import { Button, Input } from '../ui';
import { BUTTON_STACK, FIELD_COLUMN } from '../ui/buttonWidth';

const LINK =
  'font-semibold text-brand-primary-text underline underline-offset-2';
// The shortest word that can be muted.
const SHORTEST = 2;

/**
 * What a person can say no to from the explanation of a post: the post, its
 * author (of one that is paid for, all its author pays for) or a word. Each
 * can be undone in the settings, where it says so.
 */
export function SayNo({ post, onDone }: { post: Post; onDone: () => void }) {
  const { t } = useTranslation();
  const { hidePost, hideAuthor, muteWord } = useSetAside(post);
  const { hideAdvertiser } = useHideAdvertiser();
  const [isWriting, setIsWriting] = useState(false);
  const [word, setWord] = useState('');
  const [isSending, setIsSending] = useState(false);
  const username = post.profile?.username ?? '';

  const send = async (say: () => Promise<boolean>) => {
    setIsSending(true);
    const isDone = await say();
    setIsSending(false);
    if (isDone) onDone();
  };
  const submitWord = (event: FormEvent) => {
    event.preventDefault();
    if (word.trim().length >= SHORTEST) {
      void send(() => muteWord(word.trim()));
    }
  };

  return (
    <section className="space-y-3 border-t border-white/5 pt-4">
      <h3 className="text-center text-sm font-bold text-white">
        {t('post.why_seeing.say_no')}
      </h3>
      {isWriting ? (
        <form onSubmit={submitWord} className={FIELD_COLUMN}>
          <Input
            label={t('post.why_seeing.word_label')}
            placeholder={t('feedPrefs.keyword_placeholder')}
            value={word}
            maxLength={64}
            autoFocus
            onChange={(event) => setWord(event.target.value)}
          />
          <Button
            type="submit"
            variant="secondary"
            className="button-alone"
            isLoading={isSending}
            disabled={word.trim().length < SHORTEST}
          >
            {t('post.why_seeing.word_button')}
          </Button>
        </form>
      ) : (
        <div className={`${BUTTON_STACK} mx-auto`}>
          <Button
            variant="secondary"
            className="w-full"
            disabled={isSending}
            onClick={() => void send(hidePost)}
          >
            {t('post.menu.not_interested')}
          </Button>
          {post.isPromoted ? (
            <Button
              variant="secondary"
              className="w-full"
              disabled={isSending}
              onClick={() => {
                hideAdvertiser({ profileId: post.profileId, username });
                onDone();
              }}
            >
              {t('post.menu.hide_advertiser', { username })}
            </Button>
          ) : (
            <Button
              variant="secondary"
              className="w-full"
              disabled={isSending}
              onClick={() => void send(hideAuthor)}
            >
              {t('post.menu.hide_author')}
            </Button>
          )}
          <Button
            variant="secondary"
            className="w-full"
            disabled={isSending}
            onClick={() => setIsWriting(true)}
          >
            {t('post.why_seeing.mute_word')}
          </Button>
        </div>
      )}
      <p className="text-center text-balance text-white/60">
        <Trans
          i18nKey={
            post.isPromoted
              ? 'post.why_seeing.undo_paid'
              : 'post.why_seeing.undo'
          }
          t={t}
          components={{
            settings: (
              <Link
                to="/accounts/feed_prefs"
                onClick={onDone}
                className={LINK}
              />
            ),
            ads: <Link to="/accounts/ads" onClick={onDone} className={LINK} />,
          }}
        />
      </p>
    </section>
  );
}
