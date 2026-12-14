"use client";

import { store } from "../bridge";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildSpeechChunks, type SpeechChunk, type SpeechRange, type SpeechSegment } from "./speech-reading";

type EdgeVoice = string;
type AudioResult = { audio: string; boundaries: { text: string; offset: number }[] };
const VOICE_KEY = "still-reader-edge-voice";

function timedSentences(chunk: SpeechChunk, boundaries: AudioResult["boundaries"]) {
  let from = 0;
  return boundaries.map((boundary, index) => {
    const found = chunk.text.indexOf(boundary.text, from);
    const fallback = chunk.sentences[Math.min(index, chunk.sentences.length - 1)];
    const start = found < 0 ? fallback?.start ?? chunk.start : chunk.start + found;
    const end = found < 0 ? fallback?.end ?? chunk.end : start + boundary.text.length;
    if (found >= 0) from = found + boundary.text.length;
    return { offset: boundary.offset, paragraphIndex: chunk.paragraphIndex, start, end, text: chunk.text.slice(start - chunk.start, end - chunk.start) };
  });
}

export function useSpeechReading() {
  const [status, setStatus] = useState<"idle" | "playing" | "paused">("idle");
  const [current, setCurrent] = useState<SpeechSegment | null>(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<SpeechRange[]>([]);
  const [voiceId, setVoiceId] = useState<EdgeVoice>("device");
  const [voices,setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const online = true;
  const [rate, setRate] = useState(() => Math.min(2, Math.max(0.5, Number(store.getItem("still-reader-rate")) || 1)));
  const speed = useRef(rate);
  const changeRate = (value:number) => {
    setRate(value); speed.current = value;
    store.setItem("still-reader-rate", String(value));
    if(audioRef.current) audioRef.current.playbackRate = value;
  };
  const native=useRef<SpeechSynthesisUtterance|null>(null);
  useEffect(()=>{
    if(!window.speechSynthesis)return
    const list=()=>setVoices(speechSynthesis.getVoices().filter(v=>v.localService))
    list();speechSynthesis.addEventListener('voiceschanged',list)
    return ()=>{speechSynthesis.removeEventListener('voiceschanged',list);if(native.current)speechSynthesis.cancel()}
  },[]);
  const voiceRef = useRef<EdgeVoice>("device");
  const generation = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pausedRef = useRef(false);

  useEffect(() => {
    const saved = store.getItem(VOICE_KEY);
    if (saved?.startsWith("local:") || saved === "zh-CN-YunyangNeural" || saved === "zh-CN-XiaoxiaoNeural") {
      voiceRef.current = saved;
      setVoiceId(saved);
    }
    return () => {
      generation.current += 1;
      abortRef.current?.abort();
      audioRef.current?.pause();
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const stop = useCallback(() => {
    generation.current += 1;
    if(native.current){native.current=null;window.speechSynthesis?.cancel()}
    abortRef.current?.abort();
    abortRef.current = null;
    const audio = audioRef.current;
    if (audio) { audio.onended = null; audio.ontimeupdate = null; audio.onerror = null; audio.pause(); audio.removeAttribute("src"); audio.load(); }
    audioRef.current = null;
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null;
    pausedRef.current = false;
    setCurrent(null);
    setScope([]);
    setStatus("idle");
  }, []);

  const chooseVoice = useCallback((id: string) => {
    setError("");
    voiceRef.current = id;
    setVoiceId(id);
    store.setItem(VOICE_KEY, id);
  }, []);

  const play = useCallback((paragraphs: string[], ranges: SpeechRange[], showScope = false) => {
    stop();
    setError("");
    const chunks = buildSpeechChunks(paragraphs, ranges);
    if (!chunks.length) { setError("No text to read at this position."); return; }
    const run = generation.current;
    if(!online || !voiceRef.current.startsWith("zh-CN-")){
      const synth=window.speechSynthesis
      if(!synth){setError("Speech is unavailable in this browser.");return}
      const items=chunks.flatMap(c=>c.sentences)
      const playOne=(i:number)=>{
        if(generation.current!==run)return
        if(i>=items.length){stop();return}
        const item=items[i], u=new SpeechSynthesisUtterance(item.text)
        const local=synth.getVoices().filter(v=>v.localService)
        const lang=/[一-鿿]/.test(item.text)?"zh-CN":"en-US"
        const voice=local.find(v=>"local:"+v.voiceURI===voiceRef.current)||local.find(v=>v.lang===lang&&v.default)||local.find(v=>v.lang===lang)||local.find(v=>v.lang.startsWith(lang.slice(0,2)))||local[0]
        if(!voice){stop();setError("No local voice found. Enable a system voice.");return}
        u.rate=speed.current;u.voice=voice;u.lang=voice.lang;native.current=u
        u.onend=()=>playOne(i+1)
        u.onerror=()=>{if(generation.current===run){stop();setError("Voice unavailable. Try another voice.")}}
        setCurrent(item);synth.speak(u)
      }
      setScope(showScope?ranges:[]);setStatus("playing");synth.resume();playOne(0);return
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const audio = new Audio();
    audioRef.current = audio;
    setScope(showScope ? ranges : []);
    setStatus("playing");

    let next: { index: number; voice: EdgeVoice; result: Promise<AudioResult> } | null = null;
    const prepare = async (index: number, voice: EdgeVoice) => {
      const tokenResponse = await fetch("http://127.0.0.1:4319/api/still-reader/speech-token", { signal: controller.signal, cache: "no-store" });
      if (!tokenResponse.ok) throw new Error("Could not connect to the voice service.");
      const { token } = await tokenResponse.json() as { token: string };
      const response = await fetch("http://127.0.0.1:4319/api/still-reader/speech", {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Reader-Speech-Token": token },
        body: JSON.stringify({ text: chunks[index].text, voice }),
      });
      if (!response.ok) throw new Error("Voice synthesis failed. Check your connection and try again.");
      return await response.json() as AudioResult;
    };

    const speak = async (index: number): Promise<void> => {
      if (run !== generation.current) return;
      if (index >= chunks.length) { stop(); return; }
      const chunk = chunks[index];
      try {
        const voice = voiceRef.current;
        const result = await (next?.index === index && next.voice === voice ? next.result : prepare(index, voice));
        if (run !== generation.current) return;
        next = index + 1 < chunks.length ? { index: index + 1, voice: voiceRef.current, result: prepare(index + 1, voiceRef.current) } : null;
        // A prefetched request can fail before playback reaches it; report it only when needed.
        void next?.result.catch(() => {});
        const bytes = Uint8Array.from(atob(result.audio), (character) => character.charCodeAt(0));
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        audio.src = objectUrlRef.current; audio.playbackRate = speed.current;
        const timing = timedSentences(chunk, result.boundaries);
        setCurrent(chunk);
        audio.ontimeupdate = () => {
          const active = [...timing].reverse().find((item) => audio.currentTime >= item.offset);
          if (active) setCurrent((previous) => previous?.paragraphIndex === active.paragraphIndex && previous.start === active.start && previous.end === active.end ? previous : active);
        };
        audio.onended = () => { void speak(index + 1); };
        audio.onerror = () => { if (run === generation.current) { stop(); setError("Could not play the generated audio."); } };
        if (!pausedRef.current) await audio.play();
      } catch (cause) {
        if (run !== generation.current || controller.signal.aborted) return;
        if (pausedRef.current && cause instanceof DOMException && cause.name === "AbortError") return;
        stop();
        setError(cause instanceof Error ? cause.message : "Voice reading failed.");
      }
    };
    void speak(0);
  }, [stop]);

  const togglePause = useCallback(() => {
    if(native.current){if(status==="playing"){speechSynthesis.pause();setStatus("paused")}else{speechSynthesis.resume();setStatus("playing")}return}
    const audio = audioRef.current;
    if (status === "playing") { pausedRef.current = true; audio?.pause(); setStatus("paused"); }
    else if (status === "paused") {
      pausedRef.current = false;
      setStatus("playing");
      if (audio?.src) void audio.play().catch(() => { stop(); setError("Could not resume voice reading."); });
    }
  }, [status, stop]);

  return { rate, changeRate, voices, online, dismiss:()=>setError(""), status, current, scope, error, voiceId, chooseVoice, play, stop, togglePause };
}
