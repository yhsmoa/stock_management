-- ================================================================
-- label_templates — 안녕릴리(hilili) 스티커 라벨 50×70 · 70×50, 재고 앱(source='stock')용 (2026-12-12)
--
--   상품라벨(/label-print) · 상품관리 [라벨출력] 에 hilili 스티커 양식이 없었다.
--   주문 관리(1688-invoice, 주문 DB label_templates)의 안녕릴리 스티커 2종을 그대로 옮겼다.
--     원본: 571ff5fa-5cfa-4cbd-af65-71c5e4cf2c68 (50×70, 기본)
--           7d825e6b-160c-4c73-9b98-4069bc6a1c3d (70×50 — 같은 배치를 270° 돌린 것)
--   용지 · 인쇄 설정은 원본과 같다 (TSPL2 · gap 2 · 203dpi · density 14 · speed 3 · 한 장씩 자름).
--
--   원본과 다른 점:
--     · QR 요소(product_no) 삭제, 제품 정보의 "출고번호 : {product_no}" 줄 삭제 — 재고 앱에는 출고번호가 없다
--     · 배송 사이즈코드 요소(shipment_size) 삭제 — 재고 앱 라벨 data 에 없는 값이라 항상 빈칸이다
--     · 상품명: 주문 관리는 item_name 에 옵션까지 들어 있다 → 여기는 '{item_name}, {option_name}'
--       (설온 · 아이엠몽 stock 양식과 같은 방식)
--   나머지 요소의 위치 · 크기는 원본 그대로다 (QR · 사이즈코드 자리는 비어 있다).
--
--   성인 양식만 있다 (원본에도 키즈 양식이 없다). 키즈로 판정되는 상품(어린이제품 분류 · 권장연령 입력)은
--   키즈 양식을 따로 만들기 전까지 자동으로 고를 템플릿이 없다.
--
--   메인 DB(bzufmxzjanhihxahyvhb) SQL Editor 에서 한 번 실행한다. 같은 이름의 stock 양식이 있으면 넣지 않는다.
--
--   되돌리기:
--     delete from public.label_templates
--      where source = 'stock' and name in ('안녕릴리 스티커 라벨 50×70', '안녕릴리 스티커 라벨 70×50')
--        and user_ids = '{8ff29cd5-2d52-4e0a-9eee-46ed48cf0713}';
-- ================================================================

insert into public.label_templates
  (name, description, source, label_type, audiences, user_ids, printer_lang, width_mm, height_mm, gap_mm,
   media, cutter, dpi, density, speed, is_default, layout)
select v.name, v.description, 'stock', 'barcode', '{adult}', '{8ff29cd5-2d52-4e0a-9eee-46ed48cf0713}',
       'TSPL2', v.width_mm, v.height_mm, 2, 'gap', 'each', 203, 14, 3, v.is_default, v.layout::jsonb
  from (values
    ('안녕릴리 스티커 라벨 50×70', '안녕릴리 스티커 라벨 50×70 · 성인', 50::numeric, 67.5::numeric, true, $json$[
      {"id":"hi_brand","name":"브랜드 로고","type":"text","text":"HILILI",
       "x_mm":9,"y_mm":1.6,"h_mm":8.4,"max_w_mm":32,"align":"center","v_align":"middle",
       "size_pt":18,"bold":true,"overflow":"clip","font_family":"NanumSquare","letter_spacing_mm":0.2,"rotate":0},
      {"id":"hi_item","name":"상품명 + 옵션","type":"text","text":"{item_name}, {option_name}",
       "x_mm":2.2,"y_mm":12,"h_mm":17,"max_w_mm":45.6,"align":"left","v_align":"top",
       "size_pt":13,"min_pt":7,"line_gap":1.12,"overflow":"shrink","font_family":"NanumSquare","rotate":0},
      {"id":"hi_info","name":"제품 정보","type":"text",
       "text":"제조사(수입원) : 안녕릴리\n제조국 : 중국\n제조연월 : 2026.01\n주소 : 대구 동구 신천동 323-1 201\n연락처 : 010-4117-4433\n{composition}\n(심지,보강재,상표,무늬,레이스,밴드 등 제외)",
       "x_mm":2.6,"y_mm":30.6,"h_mm":23.4,"max_w_mm":45,"align":"left","v_align":"top",
       "size_pt":7.4,"min_pt":5,"line_gap":1.08,"overflow":"shrink","font_family":"NanumSquare","rotate":0},
      {"id":"hi_bc","name":"바코드","type":"barcode","field":"barcode","symbology":"128",
       "x_mm":2,"y_mm":54.6,"h_mm":6.2,"narrow":2,"wide":2,"max_w_mm":46,"align":"center",
       "human_readable":false,"rotate":0},
      {"id":"hi_bc_text","name":"바코드 번호","type":"text","field":"barcode",
       "x_mm":2,"y_mm":61.4,"h_mm":5.6,"max_w_mm":46,"align":"center","v_align":"middle",
       "size_pt":8,"min_pt":9,"overflow":"shrink","font_family":"NanumSquare","rotate":0}
    ]$json$),
    ('안녕릴리 스티커 라벨 70×50', '안녕릴리 스티커 라벨 70×50 · 성인', 70::numeric, 47.5::numeric, false, $json$[
      {"id":"hi_brand","name":"브랜드 로고","type":"text","text":"HILILI",
       "x_mm":2.85,"y_mm":7.75,"h_mm":8.4,"max_w_mm":32,"align":"center","v_align":"middle",
       "size_pt":18,"bold":true,"overflow":"clip","font_family":"NanumSquare","letter_spacing_mm":0.2,"rotate":270},
      {"id":"hi_item","name":"상품명 + 옵션","type":"text","text":"{item_name}, {option_name}",
       "x_mm":13.25,"y_mm":0.95,"h_mm":17,"max_w_mm":45.6,"align":"left","v_align":"top",
       "size_pt":13,"min_pt":7,"line_gap":1.12,"overflow":"shrink","font_family":"NanumSquare","rotate":270},
      {"id":"hi_info","name":"제품 정보","type":"text",
       "text":"제조사(수입원) : 안녕릴리\n제조국 : 중국\n제조연월 : 2026.01\n주소 : 대구 동구 신천동 323-1 201\n연락처 : 010-4117-4433\n{composition}\n(심지,보강재,상표,무늬,레이스,밴드 등 제외)",
       "x_mm":31.85,"y_mm":1.15,"h_mm":23.4,"max_w_mm":45,"align":"left","v_align":"top",
       "size_pt":7.4,"min_pt":5,"line_gap":1.08,"overflow":"shrink","font_family":"NanumSquare","rotate":270},
      {"id":"hi_bc","name":"바코드","type":"barcode","field":"barcode","symbology":"128",
       "x_mm":55.85,"y_mm":0.75,"h_mm":6.2,"narrow":2,"wide":2,"max_w_mm":46,"align":"center",
       "human_readable":false,"rotate":270},
      {"id":"hi_bc_text","name":"바코드 번호","type":"text","field":"barcode",
       "x_mm":62.65,"y_mm":0.75,"h_mm":5.6,"max_w_mm":46,"align":"center","v_align":"middle",
       "size_pt":8,"min_pt":9,"overflow":"shrink","font_family":"NanumSquare","rotate":270}
    ]$json$)
  ) as v(name, description, width_mm, height_mm, is_default, layout)
 where not exists (
   select 1 from public.label_templates t where t.source = 'stock' and t.name = v.name
 );
