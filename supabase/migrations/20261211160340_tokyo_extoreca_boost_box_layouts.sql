-- Register dedicated Tokyo 強化BOX artwork after its immutable assets are uploaded.
DO $$
DECLARE
  added integer;
BEGIN
  WITH base AS (
    SELECT b.*,
      'templates/manman-akihabara/extoreca-boost-box-v1/'
      || split_part(b.template_storage_path, '/', 4) || '/' || b.total_slots || '.png' AS boosted_asset
    FROM public.layout_template b
    WHERE b.store = 'manman-akihabara' AND b.kind IN ('store', 'postal') AND b.is_active
      AND b.total_slots IN (1, 4, 6, 9, 30) AND b.slug = 'box_' || b.total_slots
      AND b.grid_cols * b.grid_rows = b.total_slots AND b.img_width = 1240 AND b.img_height = 1760
  )
  INSERT INTO public.layout_template
    (store, franchise, kind, name, slug, grid_cols, grid_rows, total_slots, img_width, img_height,
     template_storage_path, card_back_storage_path, layout_config, skip_price_low, is_default, is_active, priority)
  SELECT b.store, b.franchise, b.kind, '強化BOX買取表 ' || b.total_slots || '枠', 'extoreca_boost_box_' || b.total_slots,
    b.grid_cols, b.grid_rows, b.total_slots, b.img_width, b.img_height,
    b.boosted_asset, b.card_back_storage_path, b.layout_config, b.skip_price_low, false, true, b.priority
  FROM base b
  JOIN storage.objects o ON o.bucket_id = 'haraka-images' AND o.name = b.boosted_asset;
  GET DIAGNOSTICS added = ROW_COUNT;
  IF added <> 50 THEN
    RAISE EXCEPTION 'Expected a store and postal 強化BOX template for five sizes and five franchises, inserted %', added;
  END IF;
END $$;
