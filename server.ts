import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Shared Gemini AI Client
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

// Canonical Gemini 3.8 TTS Prebuilt Voices
// Female anchors: Aoede, Kore, Zephyr, Despina, Callirrhoe, Autonoe, Leda, Sulafat, Pulcherrima, Vindemiatrix
// Male anchors: Puck, Charon, Fenrir, Orus, Algieba, Enceladus, Iapetus, Rasalgethi, Schedar, Umbriel
const VOICE_MAPPING: Record<string, { baseVoice: string; gender: 'male' | 'female'; styleHint: string }> = {
  // Female Voices
  'Aoede': { baseVoice: 'Aoede', gender: 'female', styleHint: 'Warm, elegant, confident, natural cadence' },
  'Kore': { baseVoice: 'Kore', gender: 'female', styleHint: 'Bright, cheerful, enthusiastic, crisp tone' },
  'Zephyr': { baseVoice: 'Zephyr', gender: 'female', styleHint: 'Calm, gentle, soothing, relaxed flow' },
  'Despina': { baseVoice: 'Despina', gender: 'female', styleHint: 'Warm, articulate, storyteller cadence' },
  'Callirrhoe': { baseVoice: 'Callirrhoe', gender: 'female', styleHint: 'Friendly, clear, engaging presenter' },
  'Autonoe': { baseVoice: 'Autonoe', gender: 'female', styleHint: 'Professional, articulate, corporate tone' },
  'Leda': { baseVoice: 'Leda', gender: 'female', styleHint: 'Soft, empathetic, warm and emotional' },
  'Sulafat': { baseVoice: 'Sulafat', gender: 'female', styleHint: 'Energetic, modern influencer, persuasive' },
  'Pulcherrima': { baseVoice: 'Pulcherrima', gender: 'female', styleHint: 'Melodic, smooth, poetic narrator' },
  'Vindemiatrix': { baseVoice: 'Vindemiatrix', gender: 'female', styleHint: 'Polished, trustworthy news anchor' },
  'Achernar': { baseVoice: 'Aoede', gender: 'female', styleHint: 'Inspiring, warm female voice with clear diction' },
  'Erinome': { baseVoice: 'Kore', gender: 'female', styleHint: 'Vibrant, dynamic young female voice' },
  'Gacrux': { baseVoice: 'Zephyr', gender: 'female', styleHint: 'Soft, serene, comforting female voice' },
  'Laomedeia': { baseVoice: 'Despina', gender: 'female', styleHint: 'Sophisticated, pleasant female narrator' },

  // Male Voices
  'Puck': { baseVoice: 'Puck', gender: 'male', styleHint: 'Warm, casual, authentic conversational male voice' },
  'Charon': { baseVoice: 'Charon', gender: 'male', styleHint: 'Deep, authoritative, serious male baritone' },
  'Fenrir': { baseVoice: 'Fenrir', gender: 'male', styleHint: 'Resonant, powerful, energetic male voice' },
  'Orus': { baseVoice: 'Orus', gender: 'male', styleHint: 'Articulate, confident, friendly male narrator' },
  'Algieba': { baseVoice: 'Algieba', gender: 'male', styleHint: 'Modern, crisp, podcast host male voice' },
  'Enceladus': { baseVoice: 'Enceladus', gender: 'male', styleHint: 'Bold, decisive, commercial voiceover male' },
  'Iapetus': { baseVoice: 'Iapetus', gender: 'male', styleHint: 'Calm, grounded, documentary narrator male' },
  'Rasalgethi': { baseVoice: 'Rasalgethi', gender: 'male', styleHint: 'Deep, smooth, magnetic male voice' },
  'Schedar': { baseVoice: 'Schedar', gender: 'male', styleHint: 'Strong, broadcast news male anchor' },
  'Umbriel': { baseVoice: 'Umbriel', gender: 'male', styleHint: 'Casual, upbeat, friendly tech presenter male' },
  'Achird': { baseVoice: 'Puck', gender: 'male', styleHint: 'Approachable, warm Indonesian commercial male' },
  'Algenib': { baseVoice: 'Fenrir', gender: 'male', styleHint: 'Resonant, motivating, bold male voice' },
  'Alnilam': { baseVoice: 'Charon', gender: 'male', styleHint: 'Deep, commanding, formal male voice' },
  'Sadachbia': { baseVoice: 'Orus', gender: 'male', styleHint: 'Engaging, storybook male narrator' },
  'Sadaltager': { baseVoice: 'Algieba', gender: 'male', styleHint: 'Punchy, conversational male creator' },
  'Zubenelgenubi': { baseVoice: 'Enceladus', gender: 'male', styleHint: 'Rich, steady, persuasive male voiceover' },
};

function resolveVoiceConfig(voiceName: string, requestedGender?: string) {
  if (VOICE_MAPPING[voiceName]) {
    return VOICE_MAPPING[voiceName];
  }
  // If voice is a clone or unrecognized:
  if (requestedGender === 'male') {
    return { baseVoice: 'Puck', gender: 'male' as const, styleHint: 'Warm, natural male voice' };
  }
  return { baseVoice: 'Aoede', gender: 'female' as const, styleHint: 'Clear, natural female voice' };
}

// In-memory TTS Cache to make voice previews and repeated phrases lightning-fast
const ttsCache = new Map<string, { audioBase64: string; mimeType: string }>();

// 1. Single Speaker TTS endpoint (gemini-3.8-flash-lite-tts)
app.post('/api/tts', async (req, res) => {
  try {
    const { text, voice, style, lang = 'id', gender, promptModifier } = req.body;

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Teks harus diisi.' });
    }

    const resolved = resolveVoiceConfig(voice, gender);
    const cacheKey = `${resolved.baseVoice}_${resolved.gender}_${lang}_${text.trim()}_${style || ''}_${promptModifier || ''}`;

    if (ttsCache.has(cacheKey)) {
      return res.json(ttsCache.get(cacheKey));
    }

    const langName = lang === 'en' ? 'English' : (lang === 'ms' ? 'Malay (Bahasa Melayu)' : 'Indonesian (Bahasa Indonesia)');
    const voiceGenderLabel = resolved.gender === 'male' ? 'male' : 'female';
    const styleDirective = [
      `Spoken in ${langName}`,
      `${voiceGenderLabel} voice`,
      style || resolved.styleHint,
      promptModifier || '',
    ]
      .filter(Boolean)
      .join(', ');

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: text.trim(),
              speechMetadata: {
                style: styleDirective,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: resolved.baseVoice },
          },
        },
      },
    });

    const part = response.candidates?.[0]?.content?.parts?.[0];
    const audioBase64 = part?.inlineData?.data;
    const mimeType = part?.inlineData?.mimeType || 'audio/wav';

    if (!audioBase64) {
      throw new Error('Tidak ada data audio yang dihasilkan dari model.');
    }

    const result = { audioBase64, mimeType };
    // Keep cache reasonable
    if (ttsCache.size > 200) {
      const firstKey = ttsCache.keys().next().value;
      if (firstKey) ttsCache.delete(firstKey);
    }
    ttsCache.set(cacheKey, result);

    res.json(result);
  } catch (err: any) {
    console.error('Error generating TTS:', err);
    const errMsg = err?.message || '';
    if (
      err?.status === 429 ||
      errMsg.includes('429') ||
      errMsg.includes('quota') ||
      errMsg.includes('RESOURCE_EXHAUSTED') ||
      errMsg.includes('limit: 10')
    ) {
      return res.json({
        quotaExceeded: true,
        message: 'Batas kuota harian Gemini TTS Free Tier (10 request/hari) telah tercapai.',
      });
    }
    res.status(500).json({ error: errMsg || 'Gagal membuat audio voice over.' });
  }
});

// 2. Multi-Speaker Dialog TTS endpoint (gemini-3.8-flash-tts)
app.post('/api/dialog-tts', async (req, res) => {
  try {
    const { lines, speaker1Voice = 'Puck', speaker2Voice = 'Aoede', lang = 'id' } = req.body;

    if (!lines || !Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: 'Dialog harus memiliki minimal satu baris percakapan.' });
    }

    const spk1 = resolveVoiceConfig(speaker1Voice);
    let spk2 = resolveVoiceConfig(speaker2Voice);

    // If both speakers ended up with the exact same base voice, differentiate them
    if (spk1.baseVoice === spk2.baseVoice) {
      spk2 = spk1.gender === 'male' 
        ? { baseVoice: 'Charon', gender: 'male', styleHint: 'Contrasting deeper male tone' }
        : { baseVoice: 'Kore', gender: 'female', styleHint: 'Contrasting brighter female tone' };
    }

    const langName = lang === 'en' ? 'English' : (lang === 'ms' ? 'Bahasa Melayu' : 'Bahasa Indonesia');

    const parts = lines.map((line: { speaker: number; text: string }) => {
      const isSpk1 = line.speaker === 1;
      const speakerName = isSpk1 ? 'Speaker 1' : 'Speaker 2';
      return {
        text: `${speakerName}: ${line.text}`,
        speechMetadata: {
          speaker: speakerName,
          style: isSpk1 ? spk1.styleHint : spk2.styleHint,
        },
      };
    });

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash-tts',
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          multiSpeakerVoiceConfig: {
            speakerVoiceConfigs: [
              {
                speaker: 'Speaker 1',
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: spk1.baseVoice },
                },
              },
              {
                speaker: 'Speaker 2',
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: spk2.baseVoice },
                },
              },
            ],
          },
        },
      },
    });

    const part = response.candidates?.[0]?.content?.parts?.[0];
    const audioBase64 = part?.inlineData?.data;
    const mimeType = part?.inlineData?.mimeType || 'audio/wav';

    if (!audioBase64) {
      throw new Error('Tidak ada data audio dialog yang dihasilkan dari model.');
    }

    res.json({ audioBase64, mimeType });
  } catch (err: any) {
    console.error('Error generating dialog TTS:', err);
    const errMsg = err?.message || '';
    if (
      err?.status === 429 ||
      errMsg.includes('429') ||
      errMsg.includes('quota') ||
      errMsg.includes('RESOURCE_EXHAUSTED') ||
      errMsg.includes('limit: 10')
    ) {
      return res.json({
        quotaExceeded: true,
        message: 'Batas kuota harian Gemini TTS Free Tier (10 request/hari) telah tercapai.',
      });
    }
    res.status(500).json({ error: errMsg || 'Gagal membuat audio dialog.' });
  }
});

// 3. Text Generation endpoint (gemini-3.8-flash)
app.post('/api/generate-content', async (req, res) => {
  try {
    const { prompt, systemInstruction } = req.body;
    if (!prompt) {
      return res.status(400).json({ error: 'Prompt harus diisi.' });
    }

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: prompt,
      config: {
        systemInstruction,
      },
    });

    res.json({ text: response.text || '' });
  } catch (err: any) {
    console.error('Error generating text content:', err);
    res.status(500).json({ error: err.message || 'Gagal menghasilkan konten teks.' });
  }
});

// 4. Image-to-Text / Script Generator endpoint (gemini-3.8-flash)
app.post('/api/analyze-image', async (req, res) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg', prompt } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: 'Gambar harus diunggah.' });
    }

    const imagePart = {
      inlineData: {
        mimeType,
        data: imageBase64,
      },
    };

    const textPart = {
      text: prompt || 'Analisis gambar produk ini dan buatkan script voice over iklan profesional.',
    };

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: { parts: [imagePart, textPart] },
    });

    res.json({ text: response.text || '' });
  } catch (err: any) {
    console.error('Error analyzing image:', err);
    res.status(500).json({ error: err.message || 'Gagal menganalisis gambar.' });
  }
});

// 5. Audio Transcription endpoint (gemini-3.5-transcribe)
app.post('/api/transcribe', async (req, res) => {
  try {
    const { audioBase64, mimeType = 'audio/mp3', lang = 'id' } = req.body;
    if (!audioBase64) {
      return res.status(400).json({ error: 'Audio harus diunggah.' });
    }

    const audioPart = {
      inlineData: {
        mimeType,
        data: audioBase64,
      },
    };

    const langName = lang === 'en' ? 'English' : (lang === 'ms' ? 'Bahasa Melayu' : 'Bahasa Indonesia');
    const promptText = `Transkripsikan isi rekaman suara ini dengan akurat ke dalam format teks (utamakan ejaan ${langName}):`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: { parts: [audioPart, { text: promptText }] },
    });

    res.json({ text: response.text || '' });
  } catch (err: any) {
    console.error('Error transcribing audio:', err);
    res.status(500).json({ error: err.message || 'Gagal mentranskripsi audio.' });
  }
});

// Mount Vite or static server
async function startServer() {
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, () => {
    console.log(`Natural Voice AI Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
