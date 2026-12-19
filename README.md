# PromptQuiz — AI Basics & Prompt Engineering Gamification

A clean, Kahoot-style real-time quiz application for engineering students covering **Foundations of Prompt Engineering & Generative AI** across **12 curated questions**.

Students need **no login or password**—they simply enter the **6-digit Game PIN** and their **name** to join.

## 12-Question Curriculum
1. **2017 Research Paper** (*Attention Is All You Need*)
2. **GPT Full Form** (*Generative Pre-trained Transformer*)
3. **BERT Full Form** (*Bidirectional Encoder Representations from Transformers*)
4. **Prompt Framework · Role**
5. **Prompt Framework · Context**
6. **Prompt Framework · Task**
7. **Prompt Framework · Control**
8. **Prompt Framework · Output**
9. **Engineering Workflow · Whiteboarding**
10. **Applied Prompt Engineering**
11. **Generative AI · Capabilities & Limits** (text, code, audio, images, video vs. what it cannot directly create)
12. **Generative AI · Basics** (Generative vs. Discriminative AI)

## Running Locally (Full Live Multiplayer + Solo Mode)

```bash
npm install
npm start
```

- Open `http://localhost:3000` on the host/projector screen and click **Create Live Room**.
- Students on the same Wi-Fi/LAN can open the displayed network URL (`http://<your-ip>:3000`), type the 6-digit PIN + their name, and play live.

## Hosting Notes
- **GitHub Pages (Serverless Live Multiplayer + Solo Mode):** Served directly from `main` / `/ (root)`. Uses PeerJS WebRTC DataChannels so **Create Live Room** and **Student Join** work directly on GitHub Pages without a backend server, alongside **Solo Practice Mode**.
- **Local / LAN Node.js Server (Offline Classroom Wi-Fi):** Run `npm start` to use the local Express + WebSocket server.
