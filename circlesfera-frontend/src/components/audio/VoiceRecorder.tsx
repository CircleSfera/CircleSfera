import { Loader2, Mic, Pause, Play, Send, Square, Trash2 } from 'lucide-react';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useWhenLeftBehind } from '../../hooks/useWhenLeftBehind';
import { apiClient } from '../../services/api';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { logger } from '../../utils/logger';
import { isLeftBehind } from '../../utils/sharedSession';

interface VoiceRecorderProps {
  onSendVoice: (voiceData: {
    voiceUrl: string;
    voiceDuration: number;
    voiceWaveform: number[];
  }) => void;
  onCancel?: () => void;
  // Icon-only idle button for compact layouts (e.g. comment composer)
  compact?: boolean;
}

// The formats the server takes for a voice note, in order of preference:
// Chrome, Firefox and Android record webm, Safari records mp4.
const RECORDED_TYPES = ['audio/webm', 'audio/mp4'] as const;
type RecordedType = (typeof RECORDED_TYPES)[number];

// The format a recorder is asked for, when the browser says it can.
const supportedRecordedType = (): RecordedType | undefined =>
  RECORDED_TYPES.find(
    (type) =>
      typeof MediaRecorder.isTypeSupported === 'function' &&
      MediaRecorder.isTypeSupported(type),
  );

// What a recorder says it records, without the codec it adds after the
// type. A note is declared as what it is, or the server refuses it.
const recordedTypeOf = (mimeType?: string): RecordedType =>
  mimeType?.split(';')[0].includes('mp4') ? 'audio/mp4' : 'audio/webm';

export const VoiceRecorder: React.FC<VoiceRecorderProps> = ({
  onSendVoice,
  onCancel,
  compact = false,
}) => {
  const { t } = useTranslation();
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [liveWaveform, setLiveWaveform] = useState<number[]>([]);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const waveformPeaksRef = useRef<number[]>([]);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Set when a recording is thrown away: what the recorder hands over a
  // moment after it stops is then not kept.
  const discardRef = useRef(false);

  // Stops listening: the microphone is released however the recording ends.
  const releaseMicrophone = () => {
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    streamRef.current?.getTracks().forEach((track) => {
      track.stop();
    });
    streamRef.current = null;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when the recorder goes away
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      // Leaving while recording must not leave the microphone on.
      if (mediaRecorderRef.current?.state === 'recording') {
        discardRef.current = true;
        mediaRecorderRef.current.stop();
      }
      releaseMicrophone();
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
    };
  }, []);

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (isLeftBehind()) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      discardRef.current = false;
      audioChunksRef.current = [];
      waveformPeaksRef.current = [];
      const asked = supportedRecordedType();
      const recorder = asked
        ? new MediaRecorder(stream, { mimeType: asked })
        : new MediaRecorder(stream);

      // Web Audio API context setup for real waveform calculation
      try {
        const AudioContextClass =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        const ctx = new AudioContextClass();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);

        audioCtxRef.current = ctx;
        analyserRef.current = analyser;

        const dataArray = new Uint8Array(analyser.frequencyBinCount);

        const captureVolume = () => {
          if (!analyserRef.current) return;
          analyserRef.current.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const average = sum / dataArray.length;
          const normalized = Math.max(0.15, Math.min(1.0, average / 128));

          waveformPeaksRef.current.push(Number(normalized.toFixed(2)));

          // Keep a window of 16 recent samples for live visualizer
          setLiveWaveform((prev) => {
            const next = [...prev, normalized];
            return next.length > 16 ? next.slice(next.length - 16) : next;
          });

          animFrameRef.current = requestAnimationFrame(captureVolume);
        };

        captureVolume();
      } catch (_e) {
        // Fallback gracefully if Web Audio API analyser is unavailable
      }

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        releaseMicrophone();
        if (discardRef.current) {
          discardRef.current = false;
          audioChunksRef.current = [];
          return;
        }
        const blob = new Blob(audioChunksRef.current, {
          type: asked ?? recordedTypeOf(recorder.mimeType),
        });
        setRecordedBlob(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start(100);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      logger.error('Failed to access microphone:', err);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      if (timerRef.current) clearInterval(timerRef.current);
    }
  };

  // What was recorded is kept, to be sent once the Profile is back.
  useWhenLeftBehind(() => {
    stopRecording();
    previewAudioRef.current?.pause();
    setIsPreviewPlaying(false);
  });

  const cancelRecording = () => {
    // A recording in progress is thrown away, not kept for sending.
    if (isRecording) discardRef.current = true;
    stopRecording();
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }
    setIsPreviewPlaying(false);
    setRecordedBlob(null);
    setRecordingSeconds(0);
    setLiveWaveform([]);
    if (onCancel) onCancel();
  };

  const togglePreview = () => {
    if (!recordedBlob) return;

    if (isPreviewPlaying) {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      setIsPreviewPlaying(false);
    } else {
      const url = URL.createObjectURL(recordedBlob);
      const audio = new Audio(url);
      previewAudioRef.current = audio;

      audio.onended = () => {
        setIsPreviewPlaying(false);
      };

      audio
        .play()
        .then(() => setIsPreviewPlaying(true))
        .catch(() => setIsPreviewPlaying(false));
    }
  };

  const sendRecording = async () => {
    if (!recordedBlob && isRecording) {
      stopRecording();
      setTimeout(() => sendRecording(), 200);
      return;
    }

    if (!recordedBlob) return;

    try {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }

      setUploading(true);
      const formData = new FormData();
      formData.append(
        'file',
        recordedBlob,
        recordedBlob.type === 'audio/mp4'
          ? 'voice-note.m4a'
          : 'voice-note.webm',
      );

      const uploadRes = await apiClient.post<{ url: string }>(
        'uploads',
        formData,
        {
          headers: { 'Content-Type': 'multipart/form-data' },
        },
      );

      // Downsample captured peaks into 20 normalized values for persistent waveform storage
      const captured = waveformPeaksRef.current;
      let finalWaveform: number[] = [];

      if (captured.length > 0) {
        const step = Math.max(1, Math.floor(captured.length / 20));
        for (let i = 0; i < 20; i++) {
          const idx = Math.min(captured.length - 1, i * step);
          finalWaveform.push(captured[idx] || 0.3);
        }
      } else {
        finalWaveform = Array.from({ length: 20 }, () =>
          Number((0.2 + Math.random() * 0.6).toFixed(2)),
        );
      }

      onSendVoice({
        voiceUrl: uploadRes.data.url,
        voiceDuration: Math.max(1, recordingSeconds),
        voiceWaveform: finalWaveform,
      });

      setRecordedBlob(null);
      setRecordingSeconds(0);
      setLiveWaveform([]);
      setIsPreviewPlaying(false);
    } catch (err) {
      logger.error('Failed to upload voice note:', err);
      // The note stays, to be sent again.
      toast.error(apiErrorMessage(err, t, 'voice.send_error'));
    } finally {
      setUploading(false);
    }
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  if (uploading) {
    return (
      <div className="flex items-center space-x-2 px-3 py-2 bg-white/5 border border-white/10 rounded-2xl text-xs text-accent-blue font-semibold shrink-0">
        <Loader2 className="w-4 h-4 animate-spin" />
        {!compact && <span>{t('voice.uploading')}</span>}
      </div>
    );
  }

  return (
    <div
      className={`flex items-center space-x-2 shrink-0 ${
        compact && !isRecording && !recordedBlob
          ? ''
          : 'p-1.5 bg-black/40 border border-white/10 rounded-2xl'
      }`}
    >
      {!isRecording && !recordedBlob ? (
        <button
          type="button"
          onClick={startRecording}
          className={
            compact
              ? 'w-11 h-11 flex items-center justify-center bg-red-500/20 hover:bg-red-500/30 active:scale-95 text-red-400 border border-red-500/30 rounded-full transition-all shrink-0'
              : 'px-3 py-2 bg-red-500/20 hover:bg-red-500/30 active:scale-95 text-red-400 border border-red-500/30 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all'
          }
          aria-label={t('voice.record')}
          title={t('voice.record')}
        >
          <Mic className="w-4 h-4" />
          {!compact && (
            <span className="hidden sm:inline">{t('voice.record')}</span>
          )}
        </button>
      ) : isRecording ? (
        <>
          <div className="flex items-center space-x-2 px-3 py-1.5 bg-red-500/10 border border-red-500/20 rounded-xl text-xs font-bold text-red-400">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
            <span>{formatTimer(recordingSeconds)}</span>
          </div>

          <div className="flex items-center space-x-0.5 h-5 px-1">
            {(liveWaveform.length > 0
              ? liveWaveform
              : [0.2, 0.4, 0.6, 0.3, 0.7, 0.5, 0.3, 0.8]
            ).map((val, idx) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: live dynamic bars
                key={`live-bar-${idx}`}
                className="w-1 bg-red-400 rounded-full transition-all duration-75"
                style={{
                  height: `${Math.max(4, Math.min(20, Math.round(val * 20)))}px`,
                }}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={stopRecording}
            className="p-2 bg-white/10 hover:bg-white/20 active:scale-95 text-white rounded-xl transition-all"
            title={t('voice.stop')}
          >
            <Square className="w-4 h-4 fill-white" />
          </button>

          <button
            type="button"
            onClick={cancelRecording}
            className="p-2 bg-red-500/20 hover:bg-red-500/30 active:scale-95 text-red-400 rounded-xl transition-all"
            title={t('common.cancel')}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={togglePreview}
            className="p-2 bg-white/10 hover:bg-white/20 active:scale-95 text-accent-blue rounded-xl transition-all"
            title={
              isPreviewPlaying
                ? t('voice.pause_preview')
                : t('voice.play_preview')
            }
          >
            {isPreviewPlaying ? (
              <Pause className="w-4 h-4 fill-accent-blue" />
            ) : (
              <Play className="w-4 h-4 fill-accent-blue ml-0.5" />
            )}
          </button>

          <div className="px-2.5 py-1.5 bg-accent-blue/10 border border-accent-blue/20 rounded-xl text-xs font-bold text-accent-blue">
            {t('voice.ready')} ({formatTimer(recordingSeconds)})
          </div>

          <button
            type="button"
            onClick={sendRecording}
            className="p-2 bg-accent-blue text-white hover:bg-accent-blue/90 active:scale-95 rounded-xl transition-all shadow-lg"
            title={t('voice.send')}
          >
            <Send className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={cancelRecording}
            className="p-2 bg-white/10 hover:bg-white/20 active:scale-95 text-white/60 rounded-xl transition-all"
            title={t('voice.discard')}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </>
      )}
    </div>
  );
};
