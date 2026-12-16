-- Migrations whose comments were rewritten after they were applied: the SQL
-- they run is the same, only their comments changed. Prisma keeps the
-- checksum of each applied migration file, and `migrate dev` offers to reset
-- a database whose recorded checksum no longer matches the file; a copy of
-- one, such as a restored backup, inherits its record. The record is kept
-- matching the files everywhere. Each row here is a migration, the checksum of
-- its file as it was applied, and the checksum of its file now; a recorded
-- checksum moves to the new one only while it is still the old one, so a run
-- on a database that already has it, or that applied the migration from
-- another file, changes nothing. A database without the migrations table
-- yet (a new one) is left to `migrate deploy`.
DO $$
BEGIN
  IF to_regclass('_prisma_migrations') IS NULL THEN
    RETURN;
  END IF;

  UPDATE "_prisma_migrations" AS applied
  SET "checksum" = edited.new_checksum
  FROM (VALUES
    ('20260928200000_comment_is_edited',
     '3045cdc30416e3e3b0f958de8eab6a03ce00a2df55dce0efc84ee50779bf505f',
     '4f03acb59e6896502348f28690c88fe4f89f47a012a7172f1b320e5f04ec6c1b'),
    ('20261003110000_user_is_test_account',
     '6dde09f4f935a9f53c4e0add4d72a9ec033fc40f2b5a446843ef56b82075675d',
     '2835eb522bd5c72330a890c423e98dd7f1be95e9fe17b18ca59465c14795fb82'),
    ('20261105090000_profile_members',
     '96fd1c6403baaf0e5c5bd95d0364a9d67f1f675ed53808942a79eefff2064064',
     'd879f48ced161dd58fd6b204fbd22cf37103464d2e6e71ebe4625fe7e1e96dc6'),
    ('20261106090000_profile_activities',
     'f9f54537ea468f6019b79dbcab87865d13b4c6ef77a1372f6f6d11a2a2bff01b',
     '954c0e0a57f653c52af19e1416121b2afd98a615fa5a8f54a04083d6c5c84e9a'),
    ('20261112090000_account_credential_columns_dropped',
     '76a802d58c41411779eb465ecbed4e4f591d84d92b45f9d228ddb1c5dab6d140',
     'd4d31b9c7accdf7d6e45d97e427e443ee01c3530c649f10c04721b61c00e8c68'),
    ('20261118090000_live_stream_erased_with_host',
     '53428095a878a2f9dc2d334cc91723d4c4340756e5db2b0fcab2a1c202341afc',
     '711ff9bd6be24391dee7fec1bc8df5ef459a9b0f234f5ccdcb57a90c96627f00'),
    ('20261119090000_stored_file_detached',
     '131463d3829abf8cd0a9e29d14bf76415ad85a8e2005ec70bd6500dd44ce77fc',
     '9b88d04c71fd33e6393faafad50371e10f7aaa66913040c9604f2515117cb237'),
    ('20261228090000_drop_person_payout_account_column',
     '0bde3b3cf0f506db3c4b4e9ff4b9ef953fa2969136b99c8ba69447d0a8057dd3',
     'f59f1f38bbe817ff369fda79001211cc626f73855224c496c4e7e315ac2c25f6'),
    ('20270101180000_drop_dead_post_columns',
     'f82fefc02dd0430ca38ab92d82151762774121078e83463bc7c70e34ec23680f',
     '49cbca757411b9d9df2e929344c2645da3574d8944467fde59322bfd666f6b30'),
    ('20270101190000_subscription_billing_interval',
     'b67108af5b00f6736ef1352035abe74315c124cbfa88e9910dc65f5259e7babf',
     '069c53a71277521ef93607ed0ad1a97f88f1041e8f740ae1492a604610b2bff3'),
    ('20270101200000_plan_withdrawal_columns_archived',
     'f1162d6d244b68c1141fbf7cfcd54f28e76cb56a9d52cca016c507cd77d13a14',
     'c239178eb2c4c7a1594e2f4c60f9b16e0c8671987475b9051cb733dc8c4dfc1e'),
    ('20270101210000_plan_profile_colour',
     'd0bb09c63f54a7e178f44804a37607e54c6158acf8ca821fb300eea4b0c6e5be',
     '0372256da3c39b7bd88da05e95136905086a03c74d7ff0b86b105867c6ddf4e0'),
    ('20270101220000_promotion_people_reached',
     '217025b242dae59809104ee3f6ee1cdc97978381f78d80e09885eff88950f9e9',
     '0222aa2018fd3d027562b2ef1cf2acbc617aa1b38911e6999629ba1365c1ffdc'),
    ('20270101230000_outbox_requeue_refused_ids',
     '50fd6c1a015b47752cc93b5b97134b354c83562ac4bef12bf1399d4cae95fbdc',
     '399d09c9e2d8924826da2adac4b4d9e3966900e52e1d398938d358439defeb4e'),
    ('20270102090000_founding_creators',
     '0bff2f2c3dfe699f8ba3539b4bd10c8d98c501063cb73597ca9eb396da592c61',
     '782cfad6b46eee231440f2a80a7c02f4fca6f0a4bb1cee7233ee1527e97d58e0'),
    ('20270102090000_post_topic',
     '4b7463f1e65ab976a0ba2aa62fd091b9c0e6814d6591d3b4ba4a479e0dbf1f5e',
     '42e91a2fe9f4089135a44a1a99854aeec26df0eff29181ce03cd4125737892e9'),
    ('20270103090000_ad_consents',
     '06cd00f5f61f4d3052b748971f960568337e31f2dfdde2a80368d85a28cca3b7',
     'f6055000ddf5731fed3d535fd8d37a8eae4f94ab7a690b7b615edf483448c25a'),
    ('20270104090000_ad_interests',
     '8d6dd93e20e10228145bafa6ad2b772d8160483a0b7d31f844d6c282347c51fa',
     'a2eeea29cf84ddbcf33c5c1bdddfb6886d6a5b9c9ee8fbf457fad0e9ef22ef6b'),
    ('20270105090000_helpdesk_faq_today',
     '27a84a269a56186d7c9c8c00c8c6efd938f6a6bb575b94b097f7689d451217fe',
     '01ddccbedd837b62aae533128641ddb9cd0089c2ec468a40f292e883b3d2944d'),
    ('20270109090000_company_verification_worldwide',
     '2be41c62618c0389a056ec8dc2346617563918c6e022d495830bed9deb70f2d1',
     '031e9c48f9f3267d8d9bd50b4f216426e31fe2cd0246e435a2cdc80767d48772'),
    ('20270113090000_profiles_username_case_duplicates_check',
     '3b318d029fc7922fbce6d921e519cdbc3219c9ef8652e3e88658af284f9089c5',
     '9ff3cfe54d74ac34318c8302d66812c7530228ee763702c1fc64dd3cc0f1d380'),
    ('20270113090100_profiles_username_lower_index',
     '5a49247f01ab564ddee0c34ea7296c4aedce093b9c897c06753beed579317276',
     'fd8301d94c4bca1fdd20166561d0f5de962bdb82943b9f3ba3aa743496df17bf'),
    ('20270116090000_posts_in_search_engines',
     '85baacb2ef9c516cc6488052dd593559eacaddf971759e0f02ae824548db83e9',
     '8c228a3acc160aeac138798ba1e81dcfd9216de6b68052ddcf17caa76686f3ed')
  ) AS edited (migration_name, old_checksum, new_checksum)
  WHERE applied."migration_name" = edited.migration_name
    AND applied."checksum" = edited.old_checksum;
END
$$;
