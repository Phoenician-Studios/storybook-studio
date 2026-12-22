CREATE TABLE `share_link_view` (
	`share_link_id` text NOT NULL,
	`viewed_at` integer NOT NULL,
	`device` text NOT NULL,
	`browser` text NOT NULL,
	`views` integer NOT NULL,
	PRIMARY KEY(`share_link_id`, `viewed_at`, `device`, `browser`),
	FOREIGN KEY (`share_link_id`) REFERENCES `share_link`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "share_link_view_device_check" CHECK("share_link_view"."device" in ('phone', 'tablet', 'desktop', 'automated', 'other')),
	CONSTRAINT "share_link_view_browser_check" CHECK("share_link_view"."browser" in ('chrome', 'safari', 'firefox', 'edge', 'samsung', 'other')),
	CONSTRAINT "share_link_view_views_check" CHECK("share_link_view"."views" > 0)
);
