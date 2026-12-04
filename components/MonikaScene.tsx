"use client";

import React, { useEffect, useState } from "react";
import { MOOD_TO_LAYERS, MonikaMood } from "@/lib/monika-expressions";

interface MonikaSceneProps {
  mood: MonikaMood;
  nightMode: boolean;
  isThinking: boolean;
}

const layerClass =
  "pointer-events-none absolute inset-0 h-full w-full select-none";

const PRELOAD_FACE_SPRITES = [
  "eyes-normal.png",
  "eyes-closedhappy.png",
  "eyes-closedsad.png",
  "eyes-sparkle.png",
  "eyes-smug.png",
  "eyes-wide.png",
  "eyes-winkleft.png",
  "eyes-crazy.png",
  "brows-up.png",
  "brows-think.png",
  "brows-knit.png",
  "brows-furrowed.png",
  "mouth-smile.png",
  "mouth-big.png",
  "mouth-small.png",
  "mouth-smirk.png",
  "mouth-gasp.png",
  "mouth-pout.png",
  "mouth-wide.png",
  "blush-lines.png",
  "blush-shade.png",
  "spaceroom-n.png",
];

export function MonikaScene({
  mood,
  nightMode,
  isThinking,
}: MonikaSceneProps) {
  const layers = MOOD_TO_LAYERS[mood] ?? MOOD_TO_LAYERS.sweet;
  const pose = layers.pose;
  void isThinking;
  const [isBlinking, setIsBlinking] = useState(false);

  // Pré-carrega os sprites de rosto e fundo noturno para evitar qualquer piscada ao trocar humor
  useEffect(() => {
    PRELOAD_FACE_SPRITES.forEach((file) => {
      const img = new Image();
      img.src = `/monika/${file}`;
    });
  }, []);

  // Piscada natural e aleatória a cada 3.2 - 6.5 segundos
  useEffect(() => {
    if (!layers.canBlink) {
      setIsBlinking(false);
      return;
    }

    let blinkTimeout: ReturnType<typeof setTimeout>;
    let nextTimeout: ReturnType<typeof setTimeout>;

    const scheduleBlink = () => {
      const delay = 3200 + Math.random() * 3300;
      nextTimeout = setTimeout(() => {
        setIsBlinking(true);
        blinkTimeout = setTimeout(() => {
          setIsBlinking(false);
          scheduleBlink();
        }, 125);
      }, delay);
    };

    scheduleBlink();
    return () => {
      clearTimeout(nextTimeout);
      clearTimeout(blinkTimeout);
    };
  }, [layers.canBlink, mood]);

  const activeEyes = isBlinking ? "eyes-closedhappy.png" : layers.eyes;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0c0716]">
      {/* Palco 16:9 (1280x720) centralizado cobrindo a tela */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="relative aspect-video w-full min-w-[177.78vh] min-h-full">
          {/* Fundo da Sala Espacial (1280x720) */}
          <img
            src={nightMode ? "/monika/spaceroom-n.png" : "/monika/spaceroom.png"}
            alt="Space Classroom"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover transition-opacity duration-700"
          />

          {/*
            Canvas 1280x850 ancorado na base do palco 16:9, mantendo a escala 1:1
            original do Monika After Story.
          */}
          <div
            className={`pointer-events-none absolute bottom-[-3.5%] left-1/2 w-full -translate-x-1/2 aspect-[1280/850] transition-[filter] duration-700 ${
              nightMode
                ? "brightness-[0.76] contrast-[1.05] saturate-[0.88]"
                : ""
            }`}
          >
            {/* 1. Cadeira */}
            <img src="/monika/chair.png" alt="" className={layerClass} />

            {/* 2. Cabelo de trás */}
            <img src="/monika/hair-back.png" alt="" className={layerClass} />

            {/* 3. Corpo base camada 0 */}
            <img src="/monika/body-0.png" alt="" className={layerClass} />
            <img
              src="/monika/clothes-body-0.png"
              alt=""
              className={layerClass}
            />

            {/* 4. Braços atrás da mesa (-0) sempre montados para troca instantânea */}
            <div
              className={`pointer-events-none absolute inset-0 ${
                pose === "down" ? "opacity-100" : "opacity-0"
              }`}
            >
              <img
                src="/monika/b-arms-left-down-0.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-left-down-0.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/b-arms-right-down-0.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-right-down-0.png"
                alt=""
                className={layerClass}
              />
            </div>

            {/* 5. Mesa + sombra da mesa */}
            <img src="/monika/table.png" alt="" className={layerClass} />
            <img src="/monika/table-s.png" alt="" className={layerClass} />

            {/* 5.5 Braços camada 5 (depois da mesa, antes do body-1) */}
            <div
              className={`pointer-events-none absolute inset-0 ${
                pose === "crossed" ? "opacity-100" : "opacity-0"
              }`}
            >
              <img
                src="/monika/b-arms-crossed-5.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-crossed-5.png"
                alt=""
                className={layerClass}
              />
            </div>

            {/* 6. Corpo camada 1 (sobre a mesa) */}
            <img src="/monika/body-1.png" alt="" className={layerClass} />
            <img
              src="/monika/clothes-body-1.png"
              alt=""
              className={layerClass}
            />

            {/* 7. Braços apoiados na mesa (-10) sempre montados para evitar sumiço ao trocar de pose */}
            <div
              className={`pointer-events-none absolute inset-0 ${
                pose === "steepling" ? "opacity-100" : "opacity-0"
              }`}
            >
              <img
                src="/monika/b-arms-steepling-10.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-steepling-10.png"
                alt=""
                className={layerClass}
              />
            </div>
            <div
              className={`pointer-events-none absolute inset-0 ${
                pose === "crossed" ? "opacity-100" : "opacity-0"
              }`}
            >
              <img
                src="/monika/b-arms-crossed-10.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-crossed-10.png"
                alt=""
                className={layerClass}
              />
            </div>
            <div
              className={`pointer-events-none absolute inset-0 ${
                pose === "restpoint" ? "opacity-100" : "opacity-0"
              }`}
            >
              <img
                src="/monika/b-arms-left-rest-10.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-left-rest-10.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/b-arms-right-restpoint-10.png"
                alt=""
                className={layerClass}
              />
              <img
                src="/monika/c-arms-right-restpoint-10.png"
                alt=""
                className={layerClass}
              />
            </div>

            {/* 8. Cabeça e Rosto completo (com nariz) */}
            <img src="/monika/head.png" alt="" className={layerClass} />
            {layers.blush && (
              <img
                src={`/monika/${layers.blush}`}
                alt=""
                className={layerClass}
              />
            )}
            <img
              src={`/monika/${activeEyes}`}
              alt=""
              className={layerClass}
            />
            <img
              src={`/monika/${layers.brows}`}
              alt=""
              className={layerClass}
            />
            <img src="/monika/nose-def.png" alt="" className={layerClass} />
            <img
              src={`/monika/${layers.mouth}`}
              alt=""
              className={layerClass}
            />

            {/* 9. Cabelo da frente */}
            <img src="/monika/hair-front.png" alt="" className={layerClass} />
          </div>
        </div>
      </div>

      {/* Vinheta suave para dar profundidade */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 50% 42%, transparent 48%, rgba(8, 4, 16, 0.45) 100%)",
        }}
      />
    </div>
  );
}
