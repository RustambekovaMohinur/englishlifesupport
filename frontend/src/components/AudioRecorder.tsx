import React, { useState, useRef, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Mic, Square, Play, Pause, RotateCcw, AlertCircle } from 'lucide-react';

interface AudioRecorderProps {
  onAudioRecorded: (file: File | null) => void;
  existingAudio?: File | Blob | null;
}

export const AudioRecorderWidget: React.FC<AudioRecorderProps> = ({ onAudioRecorded, existingAudio }) => {
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [micUnavailable, setMicUnavailable] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const getSupportedMimeType = (): string => {
    if (typeof MediaRecorder === 'undefined') return '';
    const types = [
      'audio/mp4',
      'audio/aac',
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/ogg',
      'audio/wav',
    ];
    for (const t of types) {
      if (MediaRecorder.isTypeSupported(t)) return t;
    }
    return '';
  };

  // Initialize existingAudio URL if supplied
  useEffect(() => {
    if (existingAudio && !audioUrl) {
      const url = URL.createObjectURL(existingAudio);
      setAudioUrl(url);
    }
  }, [existingAudio, audioUrl]);

  // Revoke object URL when audioUrl changes or unmounts
  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  // Stop track streams, timer, and AudioContext safely on unmount only
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const startRecording = async () => {
    setMicUnavailable(false);
    audioChunksRef.current = [];

    // Explicit AudioContext activation on user gesture for Mobile Safari (iOS WebKit)
    try {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        const audioCtx = new AudioContextClass();
        audioCtxRef.current = audioCtx;
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }
      }
    } catch (e) {
      console.warn("AudioContext activation warning:", e);
    }

    // Guard against unsupported environments
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast.error("Audio recording is not supported in this browser. You can upload an audio file instead.", {
        id: 'mic-unsupported'
      });
      setMicUnavailable(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const mimeType = MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : MediaRecorder.isTypeSupported('audio/aac')
        ? 'audio/aac'
        : MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/wav';

      let mediaRecorder: MediaRecorder;
      try {
        const recorderOptions: MediaRecorderOptions = {};
        if (mimeType) {
          recorderOptions.mimeType = mimeType;
        }
        recorderOptions.audioBitsPerSecond = 32000;
        mediaRecorder = new MediaRecorder(stream, recorderOptions);
      } catch {
        // Safe fallback without bitrate restriction if mobile browser throws
        try {
          mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        } catch {
          mediaRecorder = new MediaRecorder(stream);
        }
      }
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const chosenMime = mimeType || getSupportedMimeType() || 'audio/mp4';
        const audioBlob = new Blob(audioChunksRef.current, { type: chosenMime });

        if (audioBlob.size === 0) {
          console.warn("[AudioRecorder] Recorded blob size is 0 bytes");
          toast.error("Recording was empty. Please check microphone permissions and try again.", {
            id: 'empty-recording-error',
          });
          onAudioRecorded(null);
          setAudioUrl(null);
          setIsRecording(false);
          setRecordingDuration(0);
          if (streamRef.current) {
            streamRef.current.getTracks().forEach((track) => track.stop());
            streamRef.current = null;
          }
          if (audioCtxRef.current) {
            audioCtxRef.current.close().catch(() => {});
            audioCtxRef.current = null;
          }
          return;
        }

        const ext = chosenMime.includes('mp4') || chosenMime.includes('aac')
          ? 'm4a'
          : chosenMime.includes('webm')
          ? 'webm'
          : chosenMime.includes('ogg')
          ? 'ogg'
          : 'wav';
        const voiceFile = new File([audioBlob], `voice_recording_${Date.now()}.${ext}`, {
          type: chosenMime,
          lastModified: Date.now(),
        });
        console.log(`[AudioRecorder] Recorded voice note: ${voiceFile.name} (${(voiceFile.size / 1024).toFixed(1)} KB, ${voiceFile.type})`);
        const url = URL.createObjectURL(voiceFile);
        setAudioUrl(url);
        onAudioRecorded(voiceFile);
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((track) => track.stop());
          streamRef.current = null;
        }
        if (audioCtxRef.current) {
          audioCtxRef.current.close().catch(() => {});
          audioCtxRef.current = null;
        }
      };

      mediaRecorder.start(250); // Slice every 250ms
      setIsRecording(true);
      setRecordingDuration(0);

      timerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      console.error("Microphone hardware error:", err);
      // DEDUPLICATED SINGLETON TOAST: Never render multiple alerts
      toast.error("Microphone permission not granted. You can upload an MP3/M4A file instead.", {
        id: 'mic-access-error'
      });
      setMicUnavailable(true);
      setIsRecording(false);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      try {
        if (mediaRecorderRef.current.state === 'recording') {
          mediaRecorderRef.current.requestData();
        }
      } catch {
        // Safe fallback
      }
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }
  };

  const resetRecording = () => {
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
    }
    onAudioRecorded(null);
    setRecordingDuration(0);
    setIsPlaying(false);
  };

  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainingSecs = secs % 60;
    return `${mins.toString().padStart(2, '0')}:${remainingSecs.toString().padStart(2, '0')}`;
  };

  return (
    <div className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40 p-5 space-y-4">
      {micUnavailable ? (
        <div className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs">
          <AlertCircle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5"/>
          <div className="space-y-1">
            <p className="font-semibold">Unable to connect to microphone</p>
            <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed">
              Check microphone permissions in your browser settings, or record with a voice recorder app and upload the audio file below.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-4 space-y-3">
          {!audioUrl ? (
            <div className="flex flex-col items-center space-y-2">
              <button
                type="button"
                onClick={isRecording ? stopRecording : startRecording}
                className={`relative flex items-center justify-center w-16 h-16 rounded-full transition-all duration-300 shadow-md ${
                  isRecording
                    ? 'bg-rose-600 text-white animate-pulse ring-4 ring-rose-500/30'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white active:scale-95'
                }`}
              >
                {isRecording ? <Square className="w-6 h-6 fill-current"/> : <Mic className="w-7 h-7"/>}
              </button>
              <span className="text-xs font-mono font-medium text-zinc-600 dark:text-zinc-400">
                {isRecording ? `Recording: ${formatTime(recordingDuration)}` : 'Click to start recording'}
              </span>
            </div>
          ) : (
            <div className="w-full space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-white dark:bg-[#161B22] border border-zinc-200 dark:border-zinc-800">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (!audioElementRef.current) return;
                      if (isPlaying) {
                        audioElementRef.current.pause();
                        setIsPlaying(false);
                      } else {
                        audioElementRef.current.play().then(() => setIsPlaying(true)).catch(() => { setIsPlaying(false); });
                      }
                    }}
                    className="p-2.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 transition-colors shrink-0"
                  >
                    {isPlaying ? <Pause className="w-4 h-4"/> : <Play className="w-4 h-4 fill-current"/>}
                  </button>
                  <span className="text-xs font-mono font-semibold text-zinc-800 dark:text-zinc-200 truncate">
                    Voice recording ready ({formatTime(recordingDuration)})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetRecording}
                  className="flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400 hover:underline px-2 py-1"
                >
                  <RotateCcw className="w-3.5 h-3.5"/> Record again
                </button>
                <audio
                  ref={audioElementRef}
                  src={audioUrl}
                  onEnded={() => setIsPlaying(false)}
                  className="hidden"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export { VoiceRecorder } from './VoiceRecorder';
export default AudioRecorderWidget;
