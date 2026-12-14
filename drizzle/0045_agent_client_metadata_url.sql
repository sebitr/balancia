ALTER TABLE "agent_clients" ADD COLUMN "metadata_url" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_clients_metadata_url_unique" ON "agent_clients" USING btree ("metadata_url");