"""Catalog of every raw data source the pipeline downloads.

kind:
  file     - direct download (zip/csv/tif); zips are extracted next to the archive
  arcgis   - ArcGIS REST layer paged to GeoJSON (EPSG:4326); `where` filters server-side
  dem      - USGS 3DEP ImageServer exportImage (handled in 01_download.py)
  quakes   - USGS ComCat FDSN event service (GeoJSON)
  macrostrat - Macrostrat columns + units API (handled in 01_download.py)

All sources are free and public. Endpoints were verified working on 2026-12-19.
"""

OR_BBOX = (-124.75, 41.85, -116.30, 46.40)
_bbox = OR_BBOX

SOURCES = [
    # ---------------- Base / context ----------------
    dict(id="census_states", group="base", kind="file",
         url="https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_state_500k.zip",
         citation="U.S. Census Bureau, 2023 Cartographic Boundary Files (1:500k), States"),
    dict(id="census_counties", group="base", kind="file",
         url="https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_us_county_500k.zip",
         citation="U.S. Census Bureau, 2023 Cartographic Boundary Files (1:500k), Counties"),
    dict(id="dem_3dep", group="base", kind="dem",
         url="https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer",
         params=dict(bbox=_bbox, width=3000, height=1600),  # ~250 m pixels
         citation="USGS 3D Elevation Program (3DEP), exported via ImageServer"),

    # ---------------- Population ----------------
    dict(id="census_places", group="population", kind="file",
         url="https://www2.census.gov/geo/tiger/GENZ2023/shp/cb_2023_41_place_500k.zip",
         citation="U.S. Census Bureau, 2023 Cartographic Boundary Files, Oregon Places"),
    dict(id="census_place_pop", group="population", kind="file",
         url="https://www2.census.gov/programs-surveys/popest/datasets/2020-2024/cities/totals/sub-est2024.csv",
         citation="U.S. Census Bureau, Vintage 2024 Subcounty Population Estimates"),

    # ---------------- Roads ----------------
    dict(id="tiger_roads", group="roads", kind="file",
         url="https://www2.census.gov/geo/tiger/TIGER2023/PRISECROADS/tl_2023_41_prisecroads.zip",
         citation="U.S. Census Bureau, TIGER/Line 2023 Primary and Secondary Roads, Oregon"),

    # ---------------- Electric grid ----------------
    dict(id="transmission_lines", group="grid", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/library_utl_or_transmission_lines_2023/FeatureServer/64",
         citation="HIFLD Electric Power Transmission Lines, clipped to Oregon (Oregon Spatial Data Library, 2023)"),
    dict(id="substations", group="grid", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/project_renewable_us_substations_2022/FeatureServer/10",
         where="STATE='OR'",
         citation="HIFLD Electric Substations 2022 (Oregon Spatial Data Library mirror)"),
    dict(id="power_plants", group="grid", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/Power_plants/FeatureServer/15",
         bbox=_bbox,
         citation="Power plants, PNW Quantitative Wildfire Risk Assessment 2023 (Oregon Spatial Data Library)"),
    dict(id="energy_corridors", group="grid", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/project_renewable_western_us_section_368_energy_corridors/FeatureServer/41",
         bbox=_bbox,
         citation="Energy Policy Act of 2005 Section 368 Energy Corridors (West-wide)"),

    # ---------------- Land status / regulation ----------------
    dict(id="land_ownership", group="land", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/Oregon_Ownership_Land_Management/FeatureServer/0",
         citation="Oregon Ownership & Land Management (BLM OR/WA, Oregon Spatial Data Library)"),
    dict(id="blm_geothermal_leases", group="land", kind="arcgis",
         url="https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_OR_Leases_and_Claims_Polygon_Hub/FeatureServer/0",
         where="CMMDTY='Geothermal'",
         citation="BLM OR/WA Leases and Claims (geothermal commodity)"),
    dict(id="sage_grouse_hma", group="land", kind="arcgis",
         url="https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_OR_Greater_Sage_Grouse_General_and_Priority_Habitat_Management_Area_Polygon_Hub/FeatureServer/0",
         max_allowable_offset=0.0005,
         citation="BLM OR Greater Sage-Grouse General and Priority Habitat Management Areas (2025 RMP amendment)"),
    dict(id="bpa_interconnection_queue", group="grid", kind="file",
         url="https://www.bpa.gov/-/media/Aep/transmission-media-documents/InterconnectionQueueOutput.xlsx",
         citation="Bonneville Power Administration, Interconnection Request Queue (xlsx, updated daily)"),
    dict(id="stanford_temp_3km", group="geothermal", kind="arcgis",
         url="https://services.arcgis.com/7CRlmWNEbeCqEJ6a/arcgis/rest/services/Stanford_Temperature_Predictions_at_3km/FeatureServer/0",
         bbox=_bbox, page_size=1000,
         citation="Stanford Thermal Earth Model, temperature at 3 km (Aljubran & Horne 2024, Geothermal Energy 12:1; OEDI 7669)"),
    dict(id="stanford_temp_5km", group="geothermal", kind="arcgis",
         url="https://services.arcgis.com/7CRlmWNEbeCqEJ6a/arcgis/rest/services/Stanford_Temperature_Predictions_at_5km/FeatureServer/0",
         bbox=_bbox, page_size=1000,
         citation="Stanford Thermal Earth Model, temperature at 5 km (Aljubran & Horne 2024, Geothermal Energy 12:1; OEDI 7669)"),
    dict(id="plss_mt_hood_parcels", group="land", kind="arcgis",
         url="https://gis.blm.gov/arcgis/rest/services/Cadastral/BLM_Natl_PLSS_CadNSDI/MapServer/2",
         where="PLSSID IN ('OR330080S0070E0','OR330090S0070E0','OR330080S0080E0','OR330090S0080E0')",
         citation="BLM National PLSS (CadNSDI) sections: T8-9S R7-8E Willamette Meridian, for the Aug 2026 Mt. Hood NF geothermal lease parcels"),
    dict(id="blm_acec", group="land", kind="arcgis",
         url="https://services1.arcgis.com/CD5mKowwN6nIaqd8/ArcGIS/rest/services/library_env_or_wa_BLM_areas_of_critical_environmental_concern_2026/FeatureServer/0",
         citation="BLM OR/WA Areas of Critical Environmental Concern"),
    dict(id="wilderness", group="land", kind="arcgis",
         url="https://services1.arcgis.com/ERdCHt0sNM6dENSD/arcgis/rest/services/Wilderness_Areas_in_the_United_States/FeatureServer/0",
         bbox=_bbox,
         citation="National Wilderness Preservation System (Wilderness Connect)"),
    dict(id="tribal_lands", group="land", kind="file",
         url="https://www2.census.gov/geo/tiger/TIGER2023/AIANNH/tl_2023_us_aiannh.zip",
         citation="U.S. Census Bureau, TIGER/Line 2023 American Indian/Alaska Native/Native Hawaiian Areas"),
    dict(id="usfs_designated_areas", group="land", kind="arcgis",
         url="https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_OtherNationalDesignatedArea_01/MapServer/0",
         bbox=_bbox, out_fields="areaname,areatype,fullname,gis_acres",
         max_allowable_offset=0.0002,  # full-detail geometry makes this server return HTTP 500
         citation="USFS EDW, National Forest Lands with Nationally Designated Management or Use Limitations"),
    dict(id="usfs_geothermal_areas", group="land", kind="arcgis",
         url="https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_SpecialInterestManagementArea_01/MapServer/0",
         where="AREATYPE='Geothermal Area'", bbox=_bbox, out_fields="areaname,areatype,gis_acres",
         citation="USFS EDW, Special Interest Management Areas (Geothermal Area)"),

    # ---------------- Geothermal indicators (DOGAMI GTILO family) ----------------
    dict(id="gtilo", group="geothermal", kind="file",
         url="https://www.oregon.gov/dogami/gtilo/data/GTILO-Release-2.zip",
         citation="DOGAMI, Geothermal Information Layer for Oregon (GTILO), Release 2, 2012"),
    dict(id="dogami_vents", group="geothermal", kind="file",
         url="https://www.oregon.gov/dogami/gtilo/data/VVO-Release-1.zip",
         citation="DOGAMI, Volcanic Vents of Oregon (VVO), Release 1"),
    dict(id="dogami_geo_power_plants", group="geothermal", kind="file",
         url="https://www.oregon.gov/dogami/gtilo/data/ORGPP-Release-1.zip",
         citation="DOGAMI, Oregon Geothermal Power Plants (ORGPP), Release 1"),
    dict(id="dogami_direct_use", group="geothermal", kind="file",
         url="https://www.oregon.gov/dogami/gtilo/data/OGDU-Release-1.zip",
         citation="DOGAMI, Oregon Geothermal Direct Use (OGDU), Release 1"),
    dict(id="earthquakes", group="geothermal", kind="quakes",
         url="https://earthquake.usgs.gov/fdsnws/event/1/query",
         params=dict(starttime="1980-01-01", minmagnitude=2.0, bbox=_bbox),
         citation="USGS ANSS Comprehensive Earthquake Catalog (ComCat)"),

    # ---------------- Geology ----------------
    dict(id="ogdc8", group="geology", kind="file",
         url="https://pubs.oregon.gov/dogami/dds/ogdc/OGDC-8/OGDC8_GIS_bundle_5.15.zip",
         citation="DOGAMI, Oregon Geologic Data Compilation (OGDC), Release 8"),
    dict(id="macrostrat_columns", group="geology", kind="macrostrat",
         url="https://macrostrat.org/api/v2",
         citation="Macrostrat (Peters et al., 2018), columns and units API, CC-BY 4.0"),

    # ---------------- Newberry ----------------
    dict(id="newberry_5529_deviation", group="newberry", kind="file",
         url="https://gdr.openei.org/files/271/Deviation_Data.csv",
         citation="AltaRock Energy / DOE GDR submission 271, Newberry EGS Demonstration Well 55-29 deviation data"),
]

BY_ID = {s["id"]: s for s in SOURCES}
