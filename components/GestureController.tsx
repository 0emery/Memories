import React, { useEffect, useRef, useState } from 'react';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

interface GestureControllerProps {
  onGesture: (gesture: 'PINCH' | 'OPEN' | 'FIST' | 'NONE') => void;
  onHandMove: (x: number, y: number) => void;
  onSwipe?: (direction: 'LEFT' | 'RIGHT') => void;
}

const GestureController: React.FC<GestureControllerProps> = ({ onGesture, onHandMove, onSwipe }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(false);
  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const requestRef = useRef<number>(0);
  const lastGesture = useRef<string>('NONE');
  const gestureDebounce = useRef<number>(0);

  // Swipe detection refs
  const positionHistory = useRef<{x: number, time: number}[]>([]);
  const lastSwipeTime = useRef<number>(0);
  const onSwipeRef = useRef(onSwipe);

  // Use refs for callbacks to avoid stale closures in the loop
  const onGestureRef = useRef(onGesture);
  const onHandMoveRef = useRef(onHandMove);

  useEffect(() => {
    onGestureRef.current = onGesture;
    onHandMoveRef.current = onHandMove;
    onSwipeRef.current = onSwipe;
  }, [onGesture, onHandMove, onSwipe]);

  useEffect(() => {
    let active = true;

    const startWebcam = async () => {
        if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ 
              video: { width: 640, height: 480, facingMode: 'user' } 
            });
            if (active && videoRef.current) {
              videoRef.current.srcObject = stream;
              videoRef.current.addEventListener('loadeddata', predictWebcam);
            }
          } catch (err) {
            console.error("Webcam access denied:", err);
          }
        }
    };

    const initMediaPipe = async () => {
      try {
        // Start webcam immediately for better UX
        startWebcam();

        const vision = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
        );
        
        if (!active) return;

        handLandmarkerRef.current = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
            delegate: "GPU"
          },
          runningMode: "VIDEO",
          numHands: 1
        });
        
        setLoaded(true);
      } catch (error) {
        console.error("Error initializing MediaPipe:", error);
      }
    };

    initMediaPipe();

    return () => {
       active = false;
       if (requestRef.current) cancelAnimationFrame(requestRef.current);
       if (videoRef.current && videoRef.current.srcObject) {
         const tracks = (videoRef.current.srcObject as MediaStream).getTracks();
         tracks.forEach(track => track.stop());
       }
    };
  }, []);

  const predictWebcam = () => {
    if (!videoRef.current) return;

    // If model hasn't loaded yet, keep looping until it is ready
    if (!handLandmarkerRef.current) {
        requestRef.current = requestAnimationFrame(predictWebcam);
        return;
    }

    const nowInMs = Date.now();
    let results;
    try {
        results = handLandmarkerRef.current.detectForVideo(videoRef.current, nowInMs);
    } catch(e) {
        console.error(e);
        requestRef.current = requestAnimationFrame(predictWebcam);
        return;
    }

    if (results.landmarks && results.landmarks.length > 0) {
      const landmarks = results.landmarks[0];
      
      const xRaw = landmarks[0].x; 
      const y = landmarks[0].y; 
      
      // Calculate normalized X (0 = Left, 1 = Right)
      // Mirror effect: Input x goes 0(left)..1(right). 
      // Rendered is 1-x.
      const currentX = 1 - xRaw;

      // Use Ref to get latest callback
      onHandMoveRef.current(currentX, y);

      // --- SWIPE DETECTION LOGIC ---
      // 1. Add current position to history
      positionHistory.current.push({ x: currentX, time: nowInMs });

      // 2. Remove old history (keep last 300ms)
      const HISTORY_WINDOW = 300; 
      positionHistory.current = positionHistory.current.filter(p => nowInMs - p.time < HISTORY_WINDOW);

      // 3. Check for Swipe
      const SWIPE_COOLDOWN = 500;
      const SWIPE_THRESHOLD = 0.15; // 15% of screen width

      if (nowInMs - lastSwipeTime.current > SWIPE_COOLDOWN && positionHistory.current.length > 2) {
          const start = positionHistory.current[0];
          const end = positionHistory.current[positionHistory.current.length - 1];
          
          const displacement = end.x - start.x;
          
          if (Math.abs(displacement) > SWIPE_THRESHOLD) {
              if (displacement > 0) {
                  // Moved to Right (X increased) -> Swipe Right
                  // Wait, if hand moves physical Right, currentX (1-raw) decreases?
                  // Raw X: 0(Left) -> 1(Right).
                  // CurrentX (1-Raw): 1(Left) -> 0(Right).
                  // So if currentX Decreases, Hand moved Right.
                  
                  // Let's re-verify direction logic for intuitive UX.
                  // If I wave my hand to the LEFT (to switch next), my hand physically goes Right to Left.
                  // Camera sees Right to Left. Raw X decreases.
                  // CurrentX (1-Raw) increases.
                  // So Displacement > 0 means Hand moved Left.
                  if (onSwipeRef.current) onSwipeRef.current('LEFT');
                  lastSwipeTime.current = nowInMs;
                  positionHistory.current = []; // Reset
              } else {
                  // Displacement < 0 means Hand moved Right.
                   if (onSwipeRef.current) onSwipeRef.current('RIGHT');
                   lastSwipeTime.current = nowInMs;
                   positionHistory.current = []; // Reset
              }
          }
      }

      const thumbTip = landmarks[4];
      const indexTip = landmarks[8];
      const middleTip = landmarks[12];
      const ringTip = landmarks[16];
      const pinkyTip = landmarks[20];
      const wrist = landmarks[0];

      const dist = (p1: any, p2: any) => {
        return Math.sqrt(
          Math.pow(p1.x - p2.x, 2) + 
          Math.pow(p1.y - p2.y, 2) + 
          Math.pow(p1.z - p2.z, 2)
        );
      };

      const tipsToWristAvg = (
        dist(indexTip, wrist) + 
        dist(middleTip, wrist) + 
        dist(ringTip, wrist) + 
        dist(pinkyTip, wrist)
      ) / 4;

      const isFist = tipsToWristAvg < 0.25;
      const isOpen = tipsToWristAvg > 0.45;

      const tipsToThumbAvg = (
        dist(indexTip, thumbTip) + 
        dist(middleTip, thumbTip) + 
        dist(ringTip, thumbTip)
      ) / 3;

      const isTogether = !isFist && tipsToThumbAvg < 0.12;

      let detectedGesture: 'PINCH' | 'OPEN' | 'FIST' | 'NONE' = 'NONE';
      
      if (isFist) {
        detectedGesture = 'FIST';
      } else if (isTogether) {
        detectedGesture = 'PINCH';
      } else if (isOpen) {
        detectedGesture = 'OPEN';
      }

      if (detectedGesture !== lastGesture.current) {
         if (nowInMs - gestureDebounce.current > 150) { 
            lastGesture.current = detectedGesture;
            gestureDebounce.current = nowInMs;
            // Use Ref to get latest callback
            onGestureRef.current(detectedGesture);
         }
      }
    }

    requestRef.current = requestAnimationFrame(predictWebcam);
  };

  return (
    <div className="fixed bottom-4 right-4 z-50 pointer-events-none opacity-80">
      <video 
        ref={videoRef} 
        className="w-32 h-24 object-cover rounded-lg border-2 border-luxury-gold shadow-lg transform scale-x-[-1]" 
        autoPlay 
        playsInline 
        muted 
      />
      {!loaded && <div className="absolute inset-0 flex items-center justify-center text-xs text-luxury-gold bg-black/50 rounded-lg">Loading AI...</div>}
      <div className="absolute -top-6 right-0 text-luxury-gold text-xs font-sans tracking-widest text-right">
        {lastGesture.current === 'PINCH' ? 'TOGETHER' : lastGesture.current !== 'NONE' ? lastGesture.current : 'DETECTING...'}
      </div>
    </div>
  );
};

export default GestureController;