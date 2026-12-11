-- CreateTable
CREATE TABLE "user_labels" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" VARCHAR(15) NOT NULL,
    "color" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_label_assignments" (
    "id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "target_user_id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_label_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_labels_user_id_idx" ON "user_labels"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_labels_user_id_name_key" ON "user_labels"("user_id", "name");

-- CreateIndex
CREATE INDEX "user_label_assignments_target_user_id_idx" ON "user_label_assignments"("target_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_label_assignments_owner_user_id_target_user_id_key" ON "user_label_assignments"("owner_user_id", "target_user_id");

-- AddForeignKey
ALTER TABLE "user_labels" ADD CONSTRAINT "user_labels_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_label_assignments" ADD CONSTRAINT "user_label_assignments_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_label_assignments" ADD CONSTRAINT "user_label_assignments_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_label_assignments" ADD CONSTRAINT "user_label_assignments_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "user_labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;