-- Tokyo store, pickup and custom sheets use store layouts. Postal sheets
-- and postal custom sheets use the same artwork with a postal identifier.
DO $$
DECLARE
  slots integer[] := ARRAY[1,4,6,9];
  added integer;
BEGIN
  WITH variants AS (
    SELECT native.*, base.card_back_storage_path AS box_back, base.layout_config AS box_config,
      regexp_replace(native.template_storage_path, '/store/', '/box-v1/') AS asset
    FROM public.layout_template native
    JOIN public.layout_template base USING (store,franchise,kind)
    WHERE native.store='manman-akihabara' AND native.kind='store' AND native.is_active
      AND native.total_slots=ANY(slots) AND native.slug='store_'||native.total_slots
      AND base.slug='box_30' AND base.is_active
  )
  INSERT INTO public.layout_template
    (store,franchise,kind,name,slug,grid_cols,grid_rows,total_slots,img_width,img_height,
     template_storage_path,card_back_storage_path,layout_config,skip_price_low,is_default,is_active,priority)
  SELECT v.store,v.franchise,k.kind,'BOX '||v.total_slots||'枠','box_'||v.total_slots,
    v.grid_cols,v.grid_rows,v.total_slots,v.img_width,v.img_height,v.asset,v.box_back,
    jsonb_build_object(
      'startX',v.layout_config->'startX','priceStartX',v.layout_config->'priceStartX',
      'colWidth',v.layout_config->'colWidth','cardWidth',v.layout_config->'cardWidth',
      'cardHeight',(v.layout_config->>'cardHeight')::int-(v.layout_config->>'priceBoxHeight')::int-20,
      'cardFit','contain','isSmallCard',v.layout_config->'isSmallCard',
      'priceBoxWidth',v.layout_config->'priceBoxWidth','priceBoxHeight',v.layout_config->'priceBoxHeight',
      'dateX',v.box_config->'dateX','dateY',v.box_config->'dateY',
      'rows',(SELECT jsonb_agg(jsonb_build_object('cardY',r->'cardY','priceLowY',r->'priceHighY',
                'priceHighY',(r->>'priceHighY')::int-(v.layout_config->>'priceBoxHeight')::int-4) ORDER BY n)
              FROM jsonb_array_elements(v.layout_config->'rows') WITH ORDINALITY a(r,n))
    ),false,false,true,v.priority
  FROM variants v CROSS JOIN (VALUES ('store'),('postal')) k(kind)
  JOIN storage.objects o ON o.bucket_id='haraka-images' AND o.name=v.asset
  WHERE v.grid_cols*v.grid_rows=v.total_slots AND v.img_width=1240 AND v.img_height=1760;
  GET DIAGNOSTICS added=ROW_COUNT;
  IF added<>40 THEN RAISE EXCEPTION 'Expected 40 Tokyo BOX layouts, inserted %',added; END IF;

  INSERT INTO public.layout_template
    (store,franchise,kind,name,slug,grid_cols,grid_rows,total_slots,img_width,img_height,
     template_storage_path,card_back_storage_path,layout_config,skip_price_low,is_default,is_active,priority)
  SELECT store,franchise,'postal',name,slug,grid_cols,grid_rows,total_slots,img_width,img_height,
     template_storage_path,card_back_storage_path,layout_config,skip_price_low,false,true,priority
  FROM public.layout_template WHERE store='manman-akihabara' AND kind='store' AND slug='box_30' AND is_active;
  GET DIAGNOSTICS added=ROW_COUNT;
  IF added<>5 THEN RAISE EXCEPTION 'Expected 5 Tokyo postal 30-slot layouts, inserted %',added; END IF;
END $$;
