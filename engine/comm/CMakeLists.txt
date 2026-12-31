find_package(CUDAToolkit REQUIRED)

add_library(spark_tp4_comm STATIC ring.cpp fleet.cpp collectives.cu)
target_link_libraries(spark_tp4_comm PUBLIC ibverbs CUDA::cuda_driver pthread)

# ring_test's copy, with the test hooks (collectives.cu: a stalled block for the race test); the engine links
# spark_tp4_comm, which has none
add_library(spark_tp4_comm_test STATIC ring.cpp fleet.cpp collectives.cu)
target_compile_definitions(spark_tp4_comm_test PUBLIC SPARK_TP4_COMM_TEST_HOOKS)
target_link_libraries(spark_tp4_comm_test PUBLIC ibverbs CUDA::cuda_driver pthread)

add_executable(ring_test tests/ring_test.cu)
target_link_libraries(ring_test PRIVATE spark_tp4_comm_test)

add_executable(wave4r_thermal_c2c_test tests/wave4r_thermal_c2c_test.cu)
target_link_libraries(wave4r_thermal_c2c_test PRIVATE spark_tp4_comm engram dspark)
