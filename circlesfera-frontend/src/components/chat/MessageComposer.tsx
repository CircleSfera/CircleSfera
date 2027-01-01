import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Image as ImageIcon, Mic, Send, Smile, X } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { gifsApi } from '../../services/gifs.service';
import { useSocketStore } from '../../stores/socketStore';
import { pickNativeImage } from '../../utils/nativeFilePicker';
import { queryKeys } from '../../utils/queryKeys';
import { VoiceRecorder } from '../audio/VoiceRecorder';
import { GifPicker } from './GifPicker';
import type { MessageDraft } from './useMessageDraft';
import type { useMessageSender } from './useMessageSender';

// The longest message the server accepts.
const MESSAGE_MAX_LENGTH = 5000;
// The box grows with the text up to this height, then scrolls.
const BOX_MAX_HEIGHT = 120;
// Without a key pressed for this long, the person is not writing any more.
const TYPING_ENDS_MS = 2000;

// Frequent emojis for the message box; phones already have their own keyboard.
const MESSAGE_EMOJIS = [
  '😀',
  '😂',
  '🥰',
  '😍',
  '😘',
  '😎',
  '🤔',
  '😅',
  '😢',
  '😭',
  '😡',
  '😮',
  '👍',
  '👎',
  '👏',
  '🙏',
  '💪',
  '🙌',
  '❤️',
  '🔥',
  '✨',
  '🎉',
  '💯',
  '👀',
  '😴',
  '🤗',
  '😉',
  '🤣',
  '💔',
  '✅',
];

const ICON_BUTTON =
  'p-3 rounded-full text-white/60 hover:text-white hover:bg-white/10 transition-colors';

/** Tells the other person of a chat of two while this one writes. */
function useTyping(conversationId: string, otherProfileId: string | null) {
  const { socket, startTyping, stopTyping } = useSocketStore();
  const [isTyping, setIsTyping] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // Said when they stop, send it or leave the chat.
  useEffect(() => {
    if (!isTyping || !otherProfileId) return;
    return () => stopTyping(conversationId, otherProfileId);
  }, [conversationId, otherProfileId, isTyping, stopTyping]);

  const wrote = () => {
    if (!socket || !otherProfileId) return;
    if (!isTyping) {
      setIsTyping(true);
      startTyping(conversationId, otherProfileId);
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setIsTyping(false), TYPING_ENDS_MS);
  };

  return { wrote, sent: () => setIsTyping(false) };
}

/** What the message being written answers or changes, over the box. */
function DraftBanner({
  title,
  text,
  look,
  cancelLabel,
  onCancel,
}: {
  title: string;
  text: string;
  look: { box: string; line: string; title: string };
  cancelLabel: string;
  onCancel: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10, height: 0 }}
      animate={{ opacity: 1, y: 0, height: 'auto' }}
      exit={{ opacity: 0, y: 10, height: 0 }}
      className={`flex items-center justify-between p-3 rounded-t-[20px] border-x border-t -mb-4 pb-5 pt-3 px-4 mx-2 backdrop-blur-md relative z-0 ${look.box}`}
    >
      <div className={`flex flex-col text-sm border-l-2 pl-3 ${look.line}`}>
        <div className="flex items-center gap-2">
          <span className={`font-semibold text-xs ${look.title}`}>{title}</span>
        </div>
        <span className="text-white/80 line-clamp-1 text-xs mt-0.5">
          {text}
        </span>
      </div>
      <button
        type="button"
        onClick={onCancel}
        className="p-1 bg-black/40 hover:bg-white/10 rounded-full text-white/80 hover:text-white transition-colors border border-white/10"
        aria-label={cancelLabel}
      >
        <X size={14} strokeWidth={2.5} />
      </button>
    </motion.div>
  );
}

const REPLY_LOOK = {
  box: 'bg-white/5 border-white/10',
  line: 'border-purple-500',
  title: 'text-purple-400',
};
const EDIT_LOOK = {
  box: 'bg-blue-500/10 border-blue-500/20',
  line: 'border-blue-500',
  title: 'text-blue-400',
};

/**
 * Where a message is written: text with emojis, an image, a GIF or a voice
 * note. `instead` takes its place when the person may not write.
 */
export default function MessageComposer({
  conversationId,
  otherProfileId,
  draft,
  sender,
  instead,
}: {
  conversationId: string;
  otherProfileId: string | null;
  draft: MessageDraft;
  sender: ReturnType<typeof useMessageSender>;
  instead: ReactNode;
}) {
  const { t } = useTranslation();
  const { text, setText, replyTo, editing, boxRef } = draft;
  const { isUploading } = sender;
  const [isRecording, setIsRecording] = useState(false);
  const [isEmojiPanelOpen, setIsEmojiPanelOpen] = useState(false);
  const [isGifPickerOpen, setIsGifPickerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const typing = useTyping(conversationId, otherProfileId);
  // The GIF button shows only when the server offers GIFs.
  const gifsOffered = useQuery({
    queryKey: queryKeys.gifsStatus(),
    queryFn: async () => (await gifsApi.status()).data.available,
    staleTime: 5 * 60 * 1000,
  });

  // As tall as its text, also once that is sent, put back or cancelled.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.height = 'auto';
    if (text) {
      box.style.height = `${Math.min(box.scrollHeight, BOX_MAX_HEIGHT)}px`;
    }
  }, [text, boxRef]);

  // Puts the emoji where the cursor is and leaves the cursor after it. The
  // box's own limit does not stop text put in by code, so it is checked here.
  const insertEmoji = (emoji: string) => {
    const box = boxRef.current;
    const start = box?.selectionStart ?? text.length;
    const end = box?.selectionEnd ?? text.length;
    if (text.length - (end - start) + emoji.length > MESSAGE_MAX_LENGTH) return;
    setText(text.slice(0, start) + emoji + text.slice(end));
    requestAnimationFrame(() => {
      box?.focus();
      box?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || text.length > MESSAGE_MAX_LENGTH) return;
    const taken = draft.take();
    setIsEmojiPanelOpen(false);
    typing.sent();
    const isSent = await (taken.editing
      ? sender.edit(taken.editing.id, taken.text)
      : sender.sendText(taken.text, taken.replyTo));
    if (!isSent) draft.giveBack(taken);
  };

  const pickImage = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (!file) return;
    await sender.sendImage(file);
    // The same image may be chosen again.
    input.value = '';
  };

  // The panel's look fixes its border and shadow, so an outline marks the box
  // being written in.
  const form = (
    <form
      onSubmit={submit}
      className={`flex items-end gap-1 glass-panel p-1 rounded-2xl border border-white/10 shadow-2xl shadow-black/50 has-[textarea:focus]:outline-2 has-[textarea:focus]:outline-brand-primary transition-all duration-300 ${replyTo ? 'rounded-t-[10px] border-t-0' : ''}`}
    >
      <input
        type="file"
        ref={fileInputRef}
        className="hidden"
        accept="image/*"
        onChange={(e) => void pickImage(e.currentTarget)}
      />

      <button
        type="button"
        onClick={async (e) => {
          e.preventDefault();
          const handled = await pickNativeImage(fileInputRef);
          if (!handled) fileInputRef.current?.click();
        }}
        className={`${ICON_BUTTON} shrink-0 mb-0.5 ml-0.5`}
        aria-label={t('chat.attach_image')}
      >
        <ImageIcon size={22} strokeWidth={1.5} />
      </button>

      <textarea
        ref={boxRef}
        value={text}
        maxLength={MESSAGE_MAX_LENGTH}
        onChange={(e) => {
          setText(e.target.value);
          typing.wrote();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) void submit(e);
        }}
        rows={1}
        className="flex-1 bg-transparent border-none outline-none py-3 px-2 text-white placeholder-white/40 focus:ring-0 text-[15px] resize-none overflow-hidden custom-scrollbar max-h-30 min-h-12"
        placeholder={t('chat.type_message')}
      />

      {gifsOffered.data && (
        <button
          type="button"
          onClick={() => setIsGifPickerOpen(true)}
          aria-label={t('chat.send_gif')}
          className="min-h-11 min-w-11 px-2 rounded-full text-xs font-bold tracking-wide text-white/60 hover:text-white hover:bg-white/10 transition-colors shrink-0 mb-0.5"
        >
          GIF
        </button>
      )}

      <div className="relative shrink-0 mb-0.5">
        <button
          type="button"
          onClick={() => setIsEmojiPanelOpen((open) => !open)}
          aria-label={t('chat.add_emoji')}
          aria-expanded={isEmojiPanelOpen}
          className={
            isEmojiPanelOpen
              ? 'p-3 rounded-full transition-colors text-brand-primary-text bg-brand-primary/15'
              : ICON_BUTTON
          }
        >
          <Smile size={22} strokeWidth={1.5} />
        </button>
        {isEmojiPanelOpen && (
          <fieldset className="absolute bottom-full right-0 mb-2 w-72 max-w-[calc(100vw-2rem)] glass-panel rounded-2xl border border-white/10 shadow-2xl shadow-black/50 p-2 grid grid-cols-6 z-20">
            <legend className="sr-only">{t('chat.emoji_panel')}</legend>
            {MESSAGE_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => insertEmoji(emoji)}
                className="h-11 w-11 flex items-center justify-center rounded-lg text-xl hover:bg-white/10 transition-colors"
              >
                {emoji}
              </button>
            ))}
          </fieldset>
        )}
      </div>

      {text.trim() || isUploading ? (
        <motion.button
          type="submit"
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          className="p-3 rounded-full bg-linear-to-tr from-brand-primary to-brand-secondary text-white font-semibold hover:opacity-90 disabled:opacity-50 transition-colors shrink-0 shadow-lg shadow-brand-primary/30 mb-0.5 mr-0.5"
          aria-label={t('chat.send')}
        >
          <Send size={18} fill="currentColor" className="ml-0.5" />
        </motion.button>
      ) : (
        <div className="flex items-center gap-1 group px-1 min-w-0 shrink-0 mb-0.5 mr-0.5">
          <button
            type="button"
            onClick={() => setIsRecording(true)}
            className={ICON_BUTTON}
            aria-label={t('chat.record_voice')}
          >
            <Mic size={22} strokeWidth={1.5} />
          </button>
        </div>
      )}

      <button type="submit" className="hidden" />
    </form>
  );

  return (
    <>
      <div className="px-4 md:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] pt-3 bg-transparent relative z-30 shrink-0 w-full">
        <AnimatePresence>
          {replyTo && !editing && (
            <DraftBanner
              key="reply"
              title={t('chat.replying_to', {
                username: replyTo.sender?.username ?? t('chat.user'),
              })}
              text={
                replyTo.content?.includes('"ciphertext"')
                  ? `🔒 ${t('chat.secure_message')}`
                  : replyTo.content || t('chat.attachment')
              }
              look={REPLY_LOOK}
              cancelLabel={t('chat.cancel_reply')}
              onCancel={draft.cancelReply}
            />
          )}
          {editing && (
            <DraftBanner
              key="edit"
              title={t('chat.editing_message')}
              text={editing.text}
              look={EDIT_LOOK}
              cancelLabel={t('chat.cancel_edit')}
              onCancel={draft.cancelEdit}
            />
          )}
        </AnimatePresence>

        <div className="relative z-10">
          {isRecording ? (
            <VoiceRecorder
              onSendVoice={(voice) => {
                setIsRecording(false);
                void sender.sendVoice(voice);
              }}
              onCancel={() => setIsRecording(false)}
            />
          ) : (
            (instead ?? form)
          )}
        </div>
      </div>

      <GifPicker
        isOpen={isGifPickerOpen}
        onClose={() => setIsGifPickerOpen(false)}
        onPick={(gif) => {
          setIsGifPickerOpen(false);
          void sender.sendGif(gif);
        }}
      />
    </>
  );
}
