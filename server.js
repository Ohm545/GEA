import express from "express";
import cors from "cors";
import session from "express-session";
import admin from "firebase-admin";
import { OAuth2Client } from "google-auth-library";
import { GoogleGenerativeAI } from "@google/generative-ai";
import axios from "axios";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import speech from "@google-cloud/speech";
import { TextToSpeechClient } from "@google-cloud/text-to-speech";
import dotenv from "dotenv";
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryStorage } from 'multer-storage-cloudinary';
import multer from 'multer';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.static(path.join(__dirname, "public")));
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(
  session({
    secret: process.env.SESSION_SECRET || "super-secret",
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 24 * 60 * 60 * 1000 },
  })
);

// Cloudinary configuration with CORS settings
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Set up CORS for Cloudinary resources
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

// Firebase initialization
const serviceAccount = {
  projectId: process.env.FIREBASE_PROJECT_ID,
  clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
  privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
};

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});
const db = admin.firestore();

// Google OAuth client
const oAuth2Client = new OAuth2Client(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  "postmessage"
);

// Gemini AI initialization
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const sttClient = new speech.SpeechClient({
  projectId: process.env.TTS_PROJECT_ID,
  credentials: {
    client_email: process.env.TTS_CLIENT_EMAIL,
    private_key: process.env.TTS_PRIVATE_KEY.replace(/\\n/g, "\n"),
  },
});

// ---------- Initialize Text-to-Speech Client ----------
const ttsClient = new TextToSpeechClient({
  projectId: process.env.TTS_PROJECT_ID,
  credentials: {
    client_email: process.env.TTS_CLIENT_EMAIL,
    private_key: process.env.TTS_PRIVATE_KEY.replace(/\\n/g, "\n"),
  },
});

// Cloudinary storage for multer
const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'mentor-app',
    format: async (req, file) => 'wav',
    resource_type: 'raw'
  },
});

const upload = multer({ storage: storage });

// Interview questions
const questions = [
  "Tell me about yourself and your background.",
  "What subjects or skills do you enjoy the most, and why?",
  "What are your short-term career goals for the next 2–3 years?",
  "What are your long-term aspirations for the next 8–10 years?",
  "Which skills do you think are most important to achieve your career goals?",
  "Have you faced any challenges in your learning or career journey so far?",
  "How do you prefer learning new skills – through books, courses, or hands-on projects?",
  "Do you like working alone or in teams? Why?",
  "If you had unlimited time and resources, what would you love to work on or build?",
  "What kind of mentor or guidance do you feel would help you the most right now?"
];

// Interview state (in-memory, for production use a proper store)
let currentQuestionIndex = 0;
let answers = [];

// Utility functions for roadmap generation
function cleanJsonResponse(text) {
  const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    console.error("Failed to parse JSON response:", cleaned);
    throw new Error("Invalid JSON response from AI model");
  }
}

async function getGeminiRoadmap(skill) {
  console.log(`[DEBUG] Generating roadmap for skill: ${skill}`);
  
  const prompt = `You are a world-class tutor.
  Create a comprehensive learning roadmap for "${skill}".
  Break it into 3-4 phases, each with 3-5 subtopics.
  Respond ONLY in valid JSON format without any markdown:
  [
    {
      "phase": "Phase 1: Foundation",
      "subtopics": ["Basic concepts", "Terminology", "Fundamental principles"]
    },
    {
      "phase": "Phase 2: Intermediate",
      "subtopics": ["Core techniques", "Practical applications", "Common tools"]
    }
  ]`;

  try {
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
    const result = await model.generateContent(prompt);
    const response = await result.response;
    const roadmap = cleanJsonResponse(response.text());
    console.log(`[DEBUG] Successfully generated roadmap with ${roadmap.length} phases`);
    return roadmap;
  } catch (error) {
    console.error("Error generating roadmap:", error);
    throw error;
  }
}

async function getYoutubeVideos(query) {
  console.log(`[DEBUG] Fetching YouTube videos for query: ${query}`);
  
  try {
    const apiKey = process.env.GOOGLE_CLOUD_API_KEY;
    if (!apiKey) {
      console.error("YouTube API key not found");
      return [{ title: "API key missing", link: "#", channel: "Error" }];
    }
    
    const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=2&q=${encodeURIComponent(query + " tutorial")}&key=${apiKey}`;
    console.log(`[DEBUG] YouTube API URL: ${url.replace(apiKey, 'API_KEY_REDACTED')}`);
    
    const res = await axios.get(url);
    console.log(`[DEBUG] YouTube API response status: ${res.status}`);
  
    if (!res.data || !res.data.items) {
      console.error("Unexpected YouTube API response structure:", res.data);
      return [{ title: "No videos found", link: "#", channel: "Try different keywords" }];
    }
    
    const videos = res.data.items.map(video => {
      const videoId = video.id.videoId || (video.id && video.id.videoId) || "unknown";
      return {
        title: video.snippet.title,
        link: `https://www.youtube.com/watch?v=${videoId}`,
        channel: video.snippet.channelTitle
      };
    });
    
    console.log(`[DEBUG] Found ${videos.length} YouTube videos`);
    return videos;
  } catch (error) {
    console.error("Error fetching YouTube videos:", error.message);
    if (error.response) {
      console.error("YouTube API error response:", error.response.data);
    }
    return [{ title: "Error loading videos", link: "#", channel: "Try again later" }];
  }
}

async function getWebResources(topic) {
  console.log(`[DEBUG] Getting web resources for topic: ${topic}`);
  
  const prompt = `Provide 2-3 high quality, real website links for learning about "${topic}". 
  Include official documentation, tutorials from reputable sources, or educational platforms.
  DO NOT include example.com or placeholder URLs. Only provide real, working educational websites.
  Return ONLY a JSON array of URLs like ["https://real-website.com/tutorial", "https://official-docs.org"] without any additional text.`;

  try {
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
    const result = await model.generateContent(prompt);
    const response = await result.response;
    const cleaned = response.text().replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    let urls;
    
    try {
      urls = JSON.parse(cleaned);
    } catch (e) {
      const urlRegex = /(https?:\/\/[^\s]+)/g;
      urls = cleaned.match(urlRegex) || [];
    }
    
    urls = urls.filter(url => !url.includes('example.com') && !url.includes('example.org'));
    
    if (urls.length === 0) {
      console.warn(`No valid URLs found for ${topic}, using fallbacks`);
      const fallbacks = {
        programming: ["https://developer.mozilla.org", "https://freecodecamp.org", "https://codecademy.com"],
        design: ["https://behance.net", "https://dribbble.com", "https://uxdesign.cc"],
        business: ["https://coursera.org", "https://edx.org", "https://hbr.org"]
      };
      let category = "programming";
      if (topic.toLowerCase().includes("design")) category = "design";
      if (topic.toLowerCase().includes("business") || topic.toLowerCase().includes("marketing")) category = "business";
      
      urls = fallbacks[category].slice(0, 2);
    }
    
    console.log(`[DEBUG] Found ${urls.length} web resources`);
    return urls.slice(0, 3);
  } catch (error) {
    console.error("Error getting web resources:", error);
    return ["https://developer.mozilla.org", "https://freecodecamp.org"];
  }
}

async function buildCourse(skill) {
  try {
    console.log(`[INFO] Building course for: ${skill}`);
    const roadmap = await getGeminiRoadmap(skill);
    
    for (const phase of roadmap) {
      console.log(`[INFO] Processing phase: ${phase.phase}`);
      phase.subtopics = await Promise.all(
        phase.subtopics.map(async (subtopic) => {
          console.log(`[INFO] Fetching resources for: ${subtopic}`);
          
          const videos = await getYoutubeVideos(`${skill} ${subtopic}`);
          const websites = await getWebResources(`${skill} ${subtopic}`);
          
          return {
            title: subtopic,
            resources: {
              videos,
              websites
            }
          };
        })
      );
    }
    
    console.log(`[INFO] Successfully built course for: ${skill}`);
    return roadmap;
  } catch (error) {
    console.error("Error building course:", error);
    throw error;
  }
}

// Speech-to-Text and Text-to-Speech functions for interview
async function speechToText(audioUrl) {
  try {
    // Download audio from Cloudinary
    const response = await axios.get(audioUrl, { responseType: 'arraybuffer' });
    const audioBytes = Buffer.from(response.data).toString('base64');

    const [sttResponse] = await sttClient.recognize({
      audio: { content: audioBytes },
      config: {
        encoding: "LINEAR16",
        languageCode: "en-US",
      },
    });

    const transcription = sttResponse.results
      .map(result => result.alternatives[0].transcript)
      .join("\n");

    return transcription;
  } catch (error) {
    console.error("Error in speechToText:", error);
    throw error;
  }
}

async function textToSpeech(text, outputFile) {
  try {
    const [response] = await ttsClient.synthesizeSpeech({
      input: { text },
      voice: { languageCode: "en-US", ssmlGender: "MALE" },
      audioConfig: { audioEncoding: "MP3" },
    });

    // Upload to Cloudinary instead of saving locally
    const uploadResponse = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          resource_type: 'raw',
          folder: 'mentor-app/audio',
          public_id: outputFile.replace('.mp3', ''),
          format: 'mp3'
        },
        (error, result) => {
          if (error) reject(error);
          else resolve(result);
        }
      );
      
      // Convert audio content to buffer and pipe to upload stream
      uploadStream.end(Buffer.from(response.audioContent, 'binary'));
    });

    return uploadResponse.secure_url;
  } catch (error) {
    console.error("Error in textToSpeech:", error);
    throw error;
  }
}

// Functions for 24x7 mentor support
async function convertSpeechToText(audioBuffer) {
  const request = {
    audio: { content: audioBuffer.toString('base64') },
    config: {
      encoding: 'WEBM_OPUS',
      sampleRateHertz: 48000,
      languageCode: 'en-US',
    },
  };

  const [response] = await sttClient.recognize(request);
  return response.results
    .map(result => result.alternatives[0].transcript)
    .join('\n');
}

async function getGeminiResponse(question, userId) {
  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
  
  // Fetch user info from database
  let userInfo = "";
  try {
    const userDoc = await db.collection("users").doc(userId).get();
    if (userDoc.exists) {
      const userData = userDoc.data();
      userInfo = `User name: ${userData.name}, Email: ${userData.email}`;
      
      // Include interview summary if available
      if (userData.summary) {
        userInfo += `. Interview summary: ${JSON.stringify(userData.summary)}`;
      }
      
      // Include roadmaps if available
      if (userData.roadmaps) {
        userInfo += `. Existing roadmaps: ${JSON.stringify(Object.keys(userData.roadmaps))}`;
      }
    }
  } catch (error) {
    console.error("Error fetching user info:", error);
  }
  
  const prompt = `As a 24/7 mentor chatbot, use this user info: ${userInfo} to answer: ${question}`;
  
  const result = await model.generateContent(prompt);
  return result.response.text();
}

async function convertTextToSpeech(text) {
  const request = {
    input: { text: text },
    voice: { languageCode: 'en-US', ssmlGender: 'NEUTRAL' },
    audioConfig: { audioEncoding: 'MP3' },
  };

  const [response] = await ttsClient.synthesizeSpeech(request);
  return response.audioContent;
}

// Function to generate skill analysis from interview answers
async function generateSkillAnalysis(answers, userId) {
  try {
    console.log(`[INFO] Generating skill analysis for user: ${userId}`);
    
    // Prepare prompt for Gemini
    const prompt = `
      Analyze these interview answers and identify the 4 most suited skills for this candidate.
      For each skill, provide:
      1. The skill name
      2. Future market value (high/medium/low) and explanation
      3. Reason why this skill was chosen based on their answers
      
      Format the response as a JSON array with objects containing:
      - skill: string
      - marketValue: string (with explanation)
      - reason: string
      
      Answers: ${JSON.stringify(answers)}
    `;
    
    // Get model and generate content
    const model = genAI.getGenerativeModel({ model: "gemini-pro" });
    const result = await model.generateContent(prompt);
    const response = await result.response;
    const text = response.text();
    
    // Parse the response
    let skills;
    try {
      // Try to extract JSON from the response
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        skills = JSON.parse(jsonMatch[0]);
      } else {
        // Fallback: create a structured response from text
        skills = text.split('\n\n').filter(item => item.trim()).map(item => {
          const lines = item.split('\n');
          return {
            skill: lines[0]?.replace(/^[-*]\s*/, '') || 'Skill',
            marketValue: lines[1]?.replace(/^Market Value:\s*/, '') || 'Not specified',
            reason: lines[2]?.replace(/^Reason:\s*/, '') || 'Not specified'
          };
        }).slice(0, 4);
      }
    } catch (parseError) {
      console.error('Error parsing Gemini response:', parseError);
      // Fallback skills data
      skills = [
        {
          skill: "Communication",
          marketValue: "High - Essential in all industries",
          reason: "Candidate demonstrated clear articulation of thoughts"
        },
        {
          skill: "Problem Solving",
          marketValue: "High - Critical for technical roles",
          reason: "Provided detailed example of handling a challenging project"
        },
        {
          skill: "Adaptability",
          marketValue: "Medium - Growing importance in changing markets",
          reason: "Showed ability to work in different environments"
        },
        {
          skill: "Technical Knowledge",
          marketValue: "High - Always in demand for specialized roles",
          reason: "Mentioned specific technologies and methodologies"
        }
      ];
    }
    
    console.log(`[INFO] Successfully generated skill analysis with ${skills.length} skills`);
    return skills;
  } catch (error) {
    console.error('Error generating skill analysis:', error);
    throw error;
  }
}

// Routes
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/start", async (req, res) => {
  currentQuestionIndex = 0;
  answers = [];
  const questionText = questions[currentQuestionIndex];
  const audioUrl = await textToSpeech(questionText, `question_${currentQuestionIndex}`);
  res.json({ audioUrl });
});

app.post("/answer", upload.single("audio"), async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "User not authenticated" });
    }

    // Get the Cloudinary URL from the uploaded file
    const audioUrl = req.file.path;
    const transcription = await speechToText(audioUrl);
    answers.push({ question: questions[currentQuestionIndex], answer: transcription });

    currentQuestionIndex++;

    if (currentQuestionIndex >= questions.length) {
      // Store answers in user document
      try {
        await db.collection("users").doc(req.session.user.id).update({
          summary: answers,
          lastUpdated: new Date()
        });
        console.log("✅ Interview answers stored for user:", req.session.user.id);
      } catch (error) {
        console.error("❌ Error storing interview answers:", error);
      }

      const finalAudio = await textToSpeech("Thank you for answering all questions.", "final");
      res.json({ audioUrl: finalAudio, answers, finished: true });
      return;
    }

    const nextQuestion = questions[currentQuestionIndex];
    const nextAudioUrl = await textToSpeech(nextQuestion, `question_${currentQuestionIndex}`);
    res.json({ audioUrl: nextAudioUrl, answers, finished: false });

  } catch (err) {
    console.error("Error in /answer route:", err);
    res.status(500).json({ error: "Something went wrong" });
  }
});

// Authentication routes
app.post("/api/auth/google", async (req, res) => {
  try {
    const { token } = req.body;
    const decodedToken = await admin.auth().verifyIdToken(token);
    const { uid, email, name, picture } = decodedToken;
    const user = {
      id: uid,
      email,
      name,
      picture,
      lastLogin: new Date(),
    };
    await db.collection("users").doc(uid).set(user, { merge: true });
    req.session.user = user;

    console.log("✅ User logged in:", user);

    res.json({ success: true, redirectUrl: "/options.html", user });
  } catch (error) {
    console.error("❌ Auth error:", error);
    res.status(401).json({ success: false, error: "Authentication failed" });
  }
});

app.post('/api/user/selection', async (req, res) => {
  try {
      const { email, option } = req.body;
    
      
      console.log(`User ${email} selected: ${option}`);
      
      res.json({ success: true, message: 'Selection recorded' });
  } catch (error) {
      console.error('Error processing user selection:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

app.get("/api/auth/status", (req, res) => {
  if (req.session.user) {
    res.json({ authenticated: true, user: req.session.user });
  } else {
    res.json({ authenticated: false });
  }
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy((err) => {
    if (err) return res.status(500).json({ success: false });
    res.json({ success: true });
  });
});

// User management routes
app.get("/api/users", async (req, res) => {
  try {
    const snapshot = await db.collection("users").get();
    const users = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/users/:id", async (req, res)=> {
  try {
    const doc = await db.collection("users").doc(req.params.id).get();
    if (!doc.exists) {
      return res.status(404).json({ error: "User not found" });
    }
    res.json({ id: doc.id, ...doc.data() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Roadmap generation route
app.post('/generate-roadmap', async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "User not authenticated" });
    }

    const { skill } = req.body;
    console.log(`[API] Received request for skill: ${skill}`);
    
    if (!skill) {
      console.error("[API] Error: Skill parameter is required");
      return res.status(400).json({ error: 'Skill parameter is required' });
    }
    
    // Check if roadmap already exists for this user
    const userDoc = await db.collection("users").doc(req.session.user.id).get();
    if (userDoc.exists) {
      const userData = userDoc.data();
      if (userData.roadmaps && userData.roadmaps[skill]) {
        console.log(`[API] Returning existing roadmap for: ${skill}`);
        return res.json(userData.roadmaps[skill]);
      }
    }
    
    // Generate new roadmap
    const roadmap = await buildCourse(skill);
    console.log(`[API] Successfully generated roadmap for: ${skill}`);
    
    // Store roadmap in user document
    try {
      const updateData = {
        [`roadmaps.${skill}`]: roadmap,
        lastUpdated: new Date()
      };
      
      await db.collection("users").doc(req.session.user.id).set(updateData, { merge: true });
      console.log("✅ Roadmap stored for user:", req.session.user.id);
    } catch (error) {
      console.error("❌ Error storing roadmap:", error);
    }
    
    res.json(roadmap);
  } catch (error) {
    console.error('[API] Error generating roadmap:', error);
    res.status(500).json({ error: 'Failed to generate roadmap' });
  }
});

// 24x7 Mentor Support Route
app.post("/ask247", upload.single('audio'), async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "User not authenticated" });
    }

    const audioText = await convertSpeechToText(req.file.buffer);
    const geminiResponse = await getGeminiResponse(audioText, req.session.user.id);
    const audioContent = await convertTextToSpeech(geminiResponse);
    res.set({
      'Content-Type': 'audio/mpeg',
      'Content-Disposition': 'attachment; filename="response.mp3"'
    });
    res.send(Buffer.from(audioContent));

  } catch (error) {
    console.error('Error processing request:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get user roadmaps
app.get('/api/user/roadmaps', async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "User not authenticated" });
    }

    const userDoc = await db.collection("users").doc(req.session.user.id).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: "User not found" });
    }
    
    const userData = userDoc.data();
    res.json(userData.roadmaps || {});
  } catch (error) {
    console.error('Error fetching user roadmaps:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// New route: Generate skill analysis from interview answers
app.post('/api/generate-results', async (req, res) => {
  try {
    if (!req.session.user) {
      return res.status(401).json({ error: "User not authenticated" });
    }

    // Get user data from Firestore
    const userDoc = await db.collection("users").doc(req.session.user.id).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: "User not found" });
    }
    
    const userData = userDoc.data();
    
    // Check if user has completed an interview
    if (!userData.summary || userData.summary.length === 0) {
      return res.status(400).json({ error: "No interview data available" });
    }
    
    // Generate skill analysis
    const skillAnalysis = await generateSkillAnalysis(userData.summary, req.session.user.id);
    
    // Store analysis in user document
    try {
      await db.collection("users").doc(req.session.user.id).update({
        skillAnalysis,
        lastUpdated: new Date()
      });
      console.log("✅ Skill analysis stored for user:", req.session.user.id);
    } catch (error) {
      console.error("❌ Error storing skill analysis:", error);
    }
    
    res.json({ skills: skillAnalysis });
  } catch (error) {
    console.error('Error generating results:', error);
    res.status(500).json({ 
      error: 'Failed to generate results',
      // Fallback data for demo purposes
      skills: [
        {
          skill: "Communication",
          marketValue: "High - Essential in all industries",
          reason: "Candidate demonstrated clear articulation of thoughts"
        },
        {
          skill: "Problem Solving",
          marketValue: "High - Critical for technical roles",
          reason: "Provided detailed example of handling a challenging project"
        },
        {
          skill: "Adaptability",
          marketValue: "Medium - Growing importance in changing markets",
          reason: "Showed ability to work in different environments"
        },
        {
          skill: "Technical Knowledge",
          marketValue: "High - Always in demand for specialized roles",
          reason: "Mentioned specific technologies and methodologies"
        }
      ]
    });
  }
});

// New route: Serve results page
app.post('/results', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'result.html'));
});

// Health check route
app.get('/health', (req, res) => {
  console.log('[API] Health check received');
  res.json({ status: 'OK', message: 'Server is running' });
});
// Add this proxy route to your backend
    app.post('/proxy-audio', async (req, res) => {
      try {
        const { audioUrl } = req.body;
        const response = await axios.get(audioUrl, {
          responseType: 'arraybuffer'
        });
        
        res.set({
          'Content-Type': 'audio/mpeg',
          'Access-Control-Allow-Origin': '*'
        });
        
        res.send(Buffer.from(response.data));
      } catch (error) {
        console.error('Error proxying audio:', error);
        res.status(500).json({ error: 'Failed to proxy audio' });
      }
    });
// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});