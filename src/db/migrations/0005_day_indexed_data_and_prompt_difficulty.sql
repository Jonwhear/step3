ALTER TABLE `case_finding` ADD `on_day` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `case_finding` ADD `image_asset_path` text;--> statement-breakpoint
ALTER TABLE `case_imaging_result` ADD `on_day` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `case_lab_result` ADD `on_day` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `case_prompt` ADD `on_day` integer;--> statement-breakpoint
ALTER TABLE `case_prompt` ADD `difficulty` integer;