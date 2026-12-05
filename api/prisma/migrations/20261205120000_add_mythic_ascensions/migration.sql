-- CreateTable: registro de transcendências (slot mítico trocado por rank lendário, sem volta)
CREATE TABLE IF NOT EXISTS "mythic_ascensions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "characterId" TEXT,
    "characterName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mythic_ascensions_pkey" PRIMARY KEY ("id")
);

-- Índice para a auditoria do usuário (linha do tempo por usuário)
CREATE INDEX IF NOT EXISTS "mythic_ascensions_userId_createdAt_idx"
    ON "mythic_ascensions"("userId", "createdAt" DESC);

-- Adiciona as chaves estrangeiras
ALTER TABLE "mythic_ascensions" DROP CONSTRAINT IF EXISTS "mythic_ascensions_userId_fkey";
ALTER TABLE "mythic_ascensions" ADD CONSTRAINT "mythic_ascensions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "mythic_ascensions" DROP CONSTRAINT IF EXISTS "mythic_ascensions_characterId_fkey";
ALTER TABLE "mythic_ascensions" ADD CONSTRAINT "mythic_ascensions_characterId_fkey"
    FOREIGN KEY ("characterId") REFERENCES "characters"("id") ON DELETE SET NULL ON UPDATE CASCADE;